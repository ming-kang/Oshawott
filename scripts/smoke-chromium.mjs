import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { launchExtension } from "./lib/browsers.mjs";
import { writeLocalFile } from "./lib/local-file.mjs";
import { freshDir } from "./lib/paths.mjs";
import { CJK_PDF, modelApi, TEST_DOWNLOAD, TEST_LARGE_DOWNLOAD, testSite } from "./lib/site.mjs";
import { checklist, newChat, until } from "./lib/smoke.mjs";

const { step, finish } = checklist();
// A `tab` target reports the same URL but cannot evaluate.
const isEngine = (target) => target.type() === "background_page" && target.url().endsWith("/engine.html");
const artifacts = await freshDir("test", "chromium");
const downloads = join(artifacts, "downloads");
await mkdir(downloads);
const localFile = await writeLocalFile(artifacts);
const models = modelApi();
const site = await testSite({ routes: models.routes });
// Hosted Linux runners disable the unprivileged namespaces Chromium's sandbox needs.
const { browser, worker, id, evaluateIn } = await launchExtension({ args: process.env.CI ? ["--no-sandbox"] : [] });
let downloadSession;
try {
	// Chromium resets a CDP client's download policy when it detaches; keep this session until the test ends.
	downloadSession = await browser.target().createCDPSession();
	await downloadSession.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
	const localTab = await browser.newPage();
	await localTab.goto(localFile.url);
	const tab = await browser.newPage();
	await tab.goto(site.url);
	const panel = await browser.newPage();
	await panel.setViewport({ width: 420, height: 820 });
	panel.on("console", (m) => m.type() === "error" && console.log("  [panel]", m.text()));
	panel.on("pageerror", (e) => console.log("  [panel]", e.message));
	await panel.goto(`chrome-extension://${id}/panel.html`);

	await panel.click("#settings-toggle");
	const providers = await until("providers in Settings", () =>
		panel.$$eval(".provider[data-provider]", (rows) => (rows.length ? rows.map((r) => r.dataset.provider) : undefined)),
	);
	await panel.click("#settings-back");
	const offscreen = await browser.waitForTarget(isEngine, { timeout: 5_000 });
	step("panel ↔ Engine (offscreen) over a Port", providers.includes("demo") && !providers.includes("anthropic"), providers.join(", "));

	const chip = await until("the tab chip", () => panel.$eval("#tab-chip .name", (n) => n.textContent || undefined));
	const tabId = await panel.evaluate(async (url) => (await chrome.tabs.query({ url: `${url}*` }))[0]?.id, site.url);
	const callPage = (target, id, method, args, frameId = 0) => evaluateIn(target, `oshawott.page(${id}, ${JSON.stringify(method)}, ${JSON.stringify(args)}, ${frameId})`);
	const snap = await callPage(offscreen, tabId, "outline", {});
	const input = snap.elements.find((e) => e.role === "textbox");
	const button = snap.elements.find((e) => e.name === "Go");
	step("page_snapshot via Broker injection", snap.title === "Oshawott test page" && input && button, `${snap.elements.length} elements; panel targets “${chip}”`);
	const withEvents = { native: false, receiptId: "smoke" };
	const plainClick = { button: "left", count: 1, modifiers: [] };
	await callPage(offscreen, tabId, "type", { ref: input.ref, text: "otters", submit: false, ...withEvents });
	await callPage(offscreen, tabId, "click", { at: { ref: button.ref }, ...plainClick, ...withEvents });
	const out = await tab.$eval("#out", (p) => p.textContent);
	step("page_type + page_click act on the page", out === "searched: otters", out);

	await panel.exposeFunction("__oshawottPageTool", (id, method, args) => callPage(offscreen, id, method, args));
	for (const { name, ok, detail } of await panel.evaluate((origin) =>
		globalThis.__oshawottTest.pageTools(origin, globalThis.__oshawottPageTool), site.url)) step(name, ok, detail);
	for (const { name, ok, detail } of await panel.evaluate((origin) =>
		globalThis.__oshawottTest.localFile(origin, globalThis.__oshawottPageTool), site.url)) step(name, ok, detail);

	const run = await evaluateIn(offscreen, `oshawott.codemode("text('hi from QuickJS'); return [1, 2, 3].map((n) => n * n)").then((r) => JSON.parse(JSON.stringify(r)))`);
	step("code mode runs in a Worker", run.ok && JSON.stringify(run.value) === "[1,4,9]", `${JSON.stringify(run.value)} ${run.output?.[0]?.text ?? ""}`);

	const pdf = await evaluateIn(offscreen, `oshawott.pdf(${JSON.stringify([...Buffer.from(CJK_PDF)])})`);
	step("a Worker reads the text of a PDF that relies on predefined character maps", pdf.read[0].text === "中文文本", JSON.stringify(pdf));
	const pdfTab = await evaluateIn(offscreen, `oshawott.browser("openTab", ${JSON.stringify({ url: `${site.url}report.pdf`, native: false })})`);
	const viewed = await callPage(offscreen, pdfTab.tabId, "fetch", { origin: new URL(site.url).origin, url: `${site.url}report.pdf`, method: "GET" }).catch(String);
	step("page_fetch gets the file of a PDF open in the browser's viewer", viewed.contentType === "application/pdf" && Object.keys(viewed.body).length === Buffer.byteLength(CJK_PDF), viewed.contentType ?? viewed);
	await evaluateIn(offscreen, `oshawott.browser("closeTab", { tabId: ${pdfTab.tabId} })`);

	const ask = async (text) => {
		await panel.type("#prompt", text);
		await panel.click("#send");
	};
	await ask("What is on this page?");
	const heading = await until("the answer in the panel", () =>
		panel.evaluate(() =>
			document.querySelector(".msg.assistant[data-live]") ? undefined : [...document.querySelectorAll(".msg.assistant .md :is(h2, h3)")].at(-1)?.textContent || undefined,
		),
	30_000);
	const tool = await panel.$$eval('.tool[data-tool="page_snapshot"]', (cards) => cards.map((c) => [c.dataset.status, c.querySelector(".tool-meta")?.textContent]));
	await panel.click("#chats-toggle");
	const title = await until("the generated chat title in the drawer", () =>
		panel.$eval('.chat-item[data-current="true"] .chat-title', (n) => n.textContent === "What is on this page?" ? n.textContent : undefined),
	);
	await panel.keyboard.press("Escape");
	await until("the chat menu closed", () => panel.evaluate(() => !document.querySelector("#chat-menu") || undefined));
	step(
		"prompt → page_snapshot on the tab → answer streamed into the panel",
		heading === "Oshawott test page" && tool[0]?.[0] === "done" && title === "What is on this page?",
		`tool ${tool[0]?.join(": ")}; title “${title}”`,
	);

	const confirmActions = async (on) => {
		await panel.click("#settings-toggle");
		const choice = `#settings-confirmActions [data-value="${on ? "on" : "off"}"]`;
		await until("the confirmation choice", () => panel.$eval(choice, (button) => !button.disabled || undefined).catch(() => undefined));
		await panel.$eval(choice, (button) => button.click());
		await until("the confirmation preference saved", () => panel.$eval(choice, (button) => button.ariaChecked === "true" && !button.disabled || undefined).catch(() => undefined));
		await panel.click("#settings-back");
	};
	const approval = () => until("the approval request", () =>
		panel.$eval("#approvals .approval .approval-target", (node) => node.textContent || undefined).catch(() => undefined), 20_000);
	const idle = (what, selector) => until(what, () => panel.evaluate((wanted) =>
		document.body.dataset.busy === "false" && document.querySelector(wanted) ? true : undefined, selector), 20_000);
	await tab.evaluate(() => {
		const fixture = document.createElement("div");
		fixture.id = "snapshot-preview-fixture";
		for (let i = 0; i < 40; i++) {
			const input = document.createElement("input");
			input.size = 1;
			fixture.append(input);
		}
		document.body.prepend(fixture);
		document.querySelector("#out").textContent = "";
	});
	await confirmActions(true);
	await ask("Click the button");
	const asked = await approval();
	const whileWaiting = await tab.$eval("#out", (p) => p.textContent);
	await panel.screenshot({ path: join(artifacts, "approval.png") });
	await panel.click('#approvals [data-decision="deny"]');
	await idle("the refused click", '.tool[data-tool="page_click"][data-status="error"]');
	const afterDeny = await tab.$eval("#out", (p) => p.textContent);
	await ask("Click the button");
	await approval();
	await newChat(panel);
	await until("the pending chat count", () => panel.$eval('#chats-toggle [data-status="approval"]', (badge) => badge.textContent === "1" || undefined).catch(() => undefined));
	await panel.click("#chats-toggle");
	await panel.locator('.chat-select:has([data-status="approval"])').click();
	await approval();
	const scope = await panel.$eval(".approval-site", (site) => site.textContent);
	const choices = await panel.$$eval("#approvals [data-decision]", (buttons) => buttons.map((button) => button.dataset.decision).sort());
	step("the menu reopens a pending chat with its site and a one-time choice",
		scope === new URL(site.url).host && choices.join() === "allow,deny", `${scope}; ${choices}`);
	await panel.click('#approvals [data-decision="allow"]');
	await idle("the allowed click", '.tool[data-tool="page_click"][data-status="done"]');
	const afterAllow = await tab.$eval("#out", (p) => p.textContent);
	const cleared = await panel.$eval("#approvals", (bar) => bar.hidden);
	step("the demo clicks a button beyond the snapshot preview only when the user allows it",
		asked.includes("Go") && whileWaiting === "" && afterDeny === "" && afterAllow.startsWith("searched:") && cleared, `asked “${asked}”; then “${afterAllow}”`);
	await confirmActions(false);

	await ask("Please sign in for me");
	const handed = await approval();
	await panel.bringToFront();
	await panel.screenshot({ path: join(artifacts, "handoff.png") });
	await panel.click('#approvals [data-action="show-tab"]');
	const shownTab = await until("the tab handed over in front", () => panel.evaluate(async (id) => (await chrome.tabs.get(id)).active || undefined, tabId)).catch(() => false);
	await panel.bringToFront();
	await panel.click('#approvals [data-decision="allow"]');
	await idle("the finished handoff", '.tool[data-tool="ask_user"][data-status="done"]');
	step("a page handed to the user shows what to do and leads to its tab", handed.includes("sign in") && shownTab, handed);

	await ask(`Open ${site.url}extract`);
	const leftover = await until("the tab left open", () => panel.$eval("#opened-tabs", (chip) => chip.textContent).catch(() => undefined), 20_000).catch(() => "nothing");
	await panel.click("#opened-tabs");
	await panel.screenshot({ path: join(artifacts, "opened-tabs.png") });
	await panel.click("#close-opened-tabs");
	const closedAll = await until("the tab closed", () => panel.evaluate(async (url) => !(await chrome.tabs.query({ url })).length && !document.querySelector("#opened-tabs"), `${site.url}extract`)).catch(() => false);
	step("the tabs a run left open are offered and closed from the composer", closedAll, leftover);

	const prompt = () => panel.$eval("#prompt", (area) => area.value);
	await panel.type("#prompt", "@Oshawott");
	await panel.locator('#mention-options [data-path^="tab:"]').click();
	const mentioned = await prompt();
	const background = await (await browser.waitForTarget((target) => target.type() === "service_worker" && target.url().includes(id))).worker();
	const { windowId } = await panel.evaluate(() => chrome.windows.getCurrent().then((window) => ({ windowId: window.id })));
	await background.evaluate((windowId) => chrome.contextMenus.onClicked.dispatch(
		{ menuItemId: "quote", selectionText: "Words on the page", pageUrl: "https://example.com/a" }, { windowId }), windowId);
	const quoted = await until("the quoted selection", async () => (await prompt()).includes("> ") && prompt()).catch(() => "nothing");
	step("a tab can be mentioned, and a selection is quoted below what is typed already",
		mentioned.trim() === `@"tab ${tabId}: ${new URL(site.url).host}"` && quoted === `${mentioned.trim()}\n\n> Words on the page\n> — https://example.com/a\n\n`, JSON.stringify([mentioned, quoted]));
	await panel.$eval("#prompt", (area) => { area.value = ""; area.dispatchEvent(new Event("input")); });
	await tab.$eval("#snapshot-preview-fixture", (fixture) => fixture.remove());

	const entry = (path) => `#entries .entry[data-path="/workspace/${path}"]`;
	const saveFile = async (path) => {
		await panel.locator(`${entry(path)} .entry-main`).click();
		await panel.locator('#file [data-action="download"]').click();
		const text = await until(`${path} downloaded`, () => readFile(join(downloads, path), "utf8"));
		await panel.click("#file-back");
		await until("the preview closed", async () => !(await panel.$("#file")) || undefined);
		return text;
	};
	await ask(`Download and measure ${site.url}items.json`);
	await panel.click("#workspace-tab");
	await until("fetch and Code Mode finished", () => panel.evaluate(() => {
		const fetch = document.querySelector('.tool[data-tool="fetch"]');
		const code = document.querySelector('.tool[data-tool="codemode"]');
		return document.body.dataset.busy === "false" && fetch?.dataset.status === "done" && code?.dataset.status === "done" || undefined;
	}), 30_000);
	const names = () => panel.$$eval("#entries .entry", (rows) => rows.map((row) => row.dataset.path.slice("/workspace/".length)));
	const files = await until("the workspace refreshed after the run", async () => { const found = await names(); return found.length === 2 && found; });
	step("fetch → Code Mode file read/write → workspace refresh", files.includes("items.json") && files.includes("items.json.stats.json"), files.join(", "));

	const downloaded = await saveFile("items.json");
	step("the panel reads a file the Engine wrote and downloads it", downloaded === TEST_DOWNLOAD, `${Buffer.byteLength(downloaded)} UTF-8 bytes`);
	await panel.screenshot({ path: join(artifacts, "workspace.png") });

	await evaluateIn(worker, "chrome.offscreen.closeDocument()");
	await until("the old Engine gone", async () => !(await browser.targets()).some(isEngine) || undefined, 5_000);
	await until("a new Engine", async () => (await browser.targets()).some(isEngine) || undefined);
	const stats = JSON.parse(await saveFile("items.json.stats.json"));
	step("files survive Engine eviction, including Code Mode writes", stats.characters === TEST_DOWNLOAD.length && stats.path === "/workspace/items.json", JSON.stringify(stats));

	await panel.click(`${entry("items.json.stats.json")} .entry-mark input`);
	await panel.click('.selection [data-action="remove"]');
	await until("the file removed", async () => (await names()).join() === "items.json" || undefined);
	await panel.click("#trash-toggle");
	const purge = '#trash [data-action="purge"]';
	await panel.locator(purge).click();
	await panel.waitForSelector(".confirm-dialog");
	await panel.keyboard.press("Tab");
	const keyboardReady = await panel.evaluate(() => document.activeElement?.matches(".confirm-action"));
	await panel.keyboard.press("Escape");
	await until("the purge cancelled", () => panel.evaluate((purge) => document.activeElement?.matches(purge) && !document.querySelector(".confirm-dialog"), purge));
	await panel.click(purge);
	await panel.waitForSelector(".confirm-dialog");
	await panel.mouse.click(4, 4);
	await until("the purge dismissed outside", async () => !(await panel.$(".confirm-dialog")) || undefined);
	step("Tab reaches confirmation; Escape and outside clicks keep the sheet and the file", keyboardReady && Boolean(await panel.$(purge)));
	await panel.click('#trash [data-action="restore"]');
	await until("the trash emptied", async () => !(await panel.$(purge)) || undefined);
	await panel.click("#trash-back");
	await until("the restored file", async () => (await names()).length === 2 || undefined);
	step("a deleted file comes back from the trash", true);
	for (const { name, ok, detail } of await panel.evaluate(() => globalThis.__oshawottTest.workspace())) step(name, ok, detail);
	for (const { name, ok, detail } of await panel.evaluate(() => globalThis.__oshawottTest.attachments())) step(name, ok, detail);
	await panel.evaluate(() => {
		const transfer = new DataTransfer();
		transfer.items.add(new File(["reload me"], "reload.txt", { type: "text/plain" }));
		const input = document.querySelector("#attachment-input");
		input.files = transfer.files;
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await panel.type("#prompt", "Reload draft");
	await new Promise((resolve) => setTimeout(resolve, 400));
	await panel.reload();
	const restored = await until("draft and history after a Panel reload", () => panel.evaluate(() => {
		const prompt = document.querySelector("#prompt");
		const attachment = document.querySelector("#attachment-tray .attachment-name")?.textContent;
		return prompt?.value === "Reload draft" && attachment === "reload.txt" && document.querySelectorAll(".msg.user .user-attachment").length === 3 || undefined;
	}));
	step("Panel reload restores per-chat drafts and attachment history", Boolean(restored));
	await panel.evaluate(() => {
		const prompt = document.querySelector("#prompt");
		prompt.value = "";
		prompt.dispatchEvent(new Event("input", { bubbles: true }));
		document.querySelector("#attachment-tray .attachment-remove")?.click();
	});
	await new Promise((resolve) => setTimeout(resolve, 250));
	for (const { name, ok, detail } of await panel.evaluate(() => globalThis.__oshawottTest.toolCards())) step(name, ok, detail);
	for (const { name, ok, detail } of await panel.evaluate((origin) => globalThis.__oshawottTest.markdown(origin), site.url)) step(name, ok, detail);
	for (const { name, ok, detail } of await panel.evaluate((origin) => globalThis.__oshawottTest.panel(origin), site.url)) step(name, ok, detail);
	step("local model API receives an actual high-thinking chat request", models.requests.some((request) => request.model === "local-reasoning" && request.reasoning_effort === "high"), `${models.requests.length} request(s)`);
	await newChat(panel);
	await until("the new chat ready", async () => !(await panel.$(".msg.user")) || undefined);
	await ask("And again?");
	await until("the second answer", () => panel.$$eval(".msg.assistant .md :is(h2, h3)", (h) => h.length === 1 || undefined), 20_000);
	await panel.click("#chats-toggle");
	const chats = await until("the chat list", () => panel.$$eval(".chat-item", (items) => (items.length ? items.length : undefined)));
	step("after the offscreen document closed, the panel works on the next Engine", chats === 3, `${chats} chats kept`);
	await panel.keyboard.press("Escape");

	for (const { name, ok, detail } of await panel.evaluate((origin) => globalThis.__oshawottTest.framed(origin), site.url)) step(name, ok && !detail.includes("scripted"), detail);

	const fresh = async (text) => {
		await newChat(panel);
		await until("a fresh chat", async () => !(await panel.$(".msg.user")) || undefined);
		await ask(text);
		await until("the fresh chat opened", () => panel.$(".msg.user"));
	};
	await fresh(`Download ${site.url}large.json`);
	await panel.click("#workspace-tab");
	await until("large text processed in Code Mode", () => panel.evaluate((stats) =>
		document.body.dataset.busy === "false" && document.querySelector('.tool[data-tool="codemode"][data-status="done"]') && document.querySelector(stats) || undefined,
	entry("large.json.stats.json")), 30_000);
	const large = await saveFile("large.json");
	const measured = JSON.parse(await saveFile("large.json.stats.json"));
	step("Code Mode reads a >1M-character single line in chunks, without the preview limit", large === TEST_LARGE_DOWNLOAD && measured.characters === TEST_LARGE_DOWNLOAD.length && measured.firstLine.length <= 160, `${measured.characters} characters`);
	const layouts = [];
	for (const width of [280, 420]) {
		await panel.setViewport({ width, height: 820 });
		for (const view of ["chat", "workspace"]) {
			await panel.click(`#${view}-tab`);
			layouts.push(await panel.evaluate((control) => {
				const tabs = document.querySelector(".view-tabs").getBoundingClientRect();
				const history = document.querySelector("#chats-toggle").getBoundingClientRect();
				const settings = document.querySelector("#settings-toggle").getBoundingClientRect();
				return {
					viewport: innerWidth, document: document.documentElement.scrollWidth, control: document.querySelector(control).getBoundingClientRect().right,
					centered: Math.abs((tabs.left + tabs.right) / 2 - innerWidth / 2) <= 1,
					clear: history.right <= tabs.left && tabs.right <= settings.left,
				};
			}, view === "chat" ? "#settings-toggle" : "#upload"));
		}
	}
	step("long URLs and JSON do not push controls outside a narrow panel and topbar tabs stay centered", layouts.every((size) => size.document <= size.viewport + 1 && size.control <= size.viewport + 1 && size.centered && size.clear), JSON.stringify(layouts));

	await panel.setViewport({ width: 280, height: 600 });
	await panel.click("#chats-toggle");
	await until("the chat menu at narrow width", () => panel.$("#chat-menu"));
	const chatMenuBox = await panel.$eval("#chat-menu", (el) => {
		const r = el.getBoundingClientRect();
		return { left: r.left, right: r.right, bottom: r.bottom, viewport: innerWidth, height: innerHeight };
	});
	await panel.keyboard.press("Escape");
	await until("the narrow chat menu closed", () => panel.evaluate(() => !document.querySelector("#chat-menu") || undefined));
	await panel.setViewport({ width: 420, height: 820 });
	step("the chat menu fits inside a narrow panel", chatMenuBox.left >= 0 && chatMenuBox.right <= chatMenuBox.viewport && chatMenuBox.bottom <= chatMenuBox.height, JSON.stringify(chatMenuBox));

	const saved = await names();
	for (const [method, path] of [["GET", "redirect-302"], ["POST", "redirect-307"]]) {
		await fresh(`${method === "POST" ? "POST" : "Download"} ${site.url}${path}`);
		const error = await until(`${method} redirect refused`, () => panel.evaluate(() => {
			const card = document.body.dataset.busy === "false" && document.querySelector('.tool[data-tool="fetch"][data-status="error"]');
			if (!card) return undefined;
			card.open = true;
			return card.querySelector(".tool-body")?.textContent || undefined;
		}), 20_000);
		await panel.click("#workspace-tab");
		step(`${method} ${path} refused without saving`, error.includes("Only redirects to the https or www form") && (await names()).join() === saved.join());
		await panel.click("#chat-tab");
	}
	const redirects = site.redirectHits();
	step("redirect destinations receive no request", redirects.get302 === 1 && redirects.post307 === 1 && redirects.target === 0, JSON.stringify(redirects));

	const initialLanguage = await panel.evaluate(() => document.documentElement.lang);
	const initialPreference = await panel.evaluate(() => localStorage.getItem("oshawott:language") ?? "system");
	const nextLanguage = initialLanguage === "en" ? "zh-CN" : "en";
	const settingsTitle = (language) => language === "en" ? "Settings" : "设置";
	const languageState = (language, preference) => panel.evaluate((expected, expectedPreference, title) => {
		const stored = localStorage.getItem("oshawott:language");
		const preferenceApplied = expectedPreference === "system" ? stored === null : stored === expectedPreference;
		const applied = document.documentElement.lang === expected && preferenceApplied
			&& document.querySelector("#settings-toggle")?.getAttribute("aria-label") === title;
		return applied ? expected : undefined;
	}, language, preference, settingsTitle(language));
	await panel.click("#settings-toggle");
	await Promise.all([
		panel.waitForNavigation({ waitUntil: "domcontentloaded" }),
		panel.click(`#settings-language [data-value="${nextLanguage}"]`),
	]);
	const switched = await until("the new language after a panel reload", () => languageState(nextLanguage, nextLanguage));
	await panel.click("#settings-toggle");
	await until("the language control after a panel reload", () => panel.$(`#settings-language [data-value="${initialPreference}"]`));
	await Promise.all([
		panel.waitForNavigation({ waitUntil: "domcontentloaded" }),
		panel.click(`#settings-language [data-value="${initialPreference}"]`),
	]);
	const languageRestored = await until("the restored language preference after a second panel reload", () => languageState(initialLanguage, initialPreference));
	step("system and explicit language selections persist and apply across panel reloads", switched === nextLanguage && languageRestored === initialLanguage,
		`${initialPreference} → ${nextLanguage} → ${initialPreference}`);

	const nativeTab = await browser.newPage();
	await nativeTab.goto(`${site.url}native`);
	const engine = await browser.waitForTarget(isEngine, { timeout: 5_000 });
	const nativeId = await panel.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id, `${site.url}native`);
	const call = (method, args = {}) => evaluateIn(engine, `oshawott.browser(${JSON.stringify(method)}, ${JSON.stringify({ tabId: nativeId, ...args })})`);
	const page = (method, args) => callPage(engine, nativeId, method, args);
	const log = () => nativeTab.$eval("#log", (p) => p.textContent);
	const refs = Object.fromEntries((await page("outline", {})).elements.map((e) => [e.name, e.ref]));
	const primary = { button: "left", clickCount: 1 };
	const press = (at) => [{ kind: "move", ...at }, { kind: "down", ...at, ...primary }, { kind: "up", ...at, ...primary }];
	const aim = async (method, args) => (await page(method, { native: true, receiptId: "native", ...args })).aim;
	const click = async (name) => call("input", { steps: press((await aim("click", { at: { ref: refs[name] }, ...plainClick })).at) });

	const attached = await call("watch", { native: true });
	await click("Trusted");
	const typed = await aim("type", { ref: refs.Field, text: "otters", submit: false });
	await call("input", { steps: [{ kind: "text", text: "otters" }, { kind: "key", key: "Enter" }] });
	const readBack = await page("field", { ref: refs.Field, text: "otters" });
	step("native click and typing reach the page as trusted input", attached.reason === undefined && typed !== undefined && readBack.value === "otters"
		&& await log() === "click:true input:true enter:true:otters ", await log());

	const framed = (await page("outline", {})).lines.find((line) => line.includes("/native-frame"));
	const [x, y, , height] = framed.match(/ at \[(\d+), (\d+)\], (\d+)×(\d+)$/).slice(1).map(Number);
	await call("input", { steps: press({ x: x + 20, y: y + height / 2 }) });
	const focusInFrame = await aim("type", { text: "4242", submit: false });
	await call("input", { steps: [{ kind: "key", key: "a", command: "selectAll" }, { kind: "text", text: "4242" }] });
	const cardNumber = () => nativeTab.frames().find((each) => each.url().includes("/native-frame")).$eval("#card", (input) => input.value);
	const card = await cardNumber();
	step("a frame from another site: the snapshot lists it, a native click focuses it, typing without a ref replaces its field", framed.startsWith("frame http://localhost") && focusInFrame.selectAll === true && card === "4242", `${framed}; field “${card}”`);

	await nativeTab.focus("#field");
	const { frameId } = (await call("frames")).find((each) => each.path === "0");
	const [cardField] = (await callPage(engine, nativeId, "outline", {}, frameId)).elements;
	await callPage(engine, nativeId, "type", { native: true, receiptId: "framed", ref: cardField.ref, text: "5353", submit: false }, frameId);
	await call("input", { steps: [{ kind: "text", text: "5353" }] });
	step("native typing reaches a field in a frame from another site by its ref", await cardNumber() === "5353" && !(await log()).includes("5353"), `field “${await cardNumber()}”`);

	const confirmed = await click("Ask");
	const blocked = await call("siteAccess").then(() => "allowed", (error) => error.message.split("\n")[0]);
	await call("answerDialog", { accept: true });
	step("a confirm() stops native input and blocks the page until answered", confirmed.dialog?.type === "confirm" && confirmed.dialog.message === "Delete it?"
		&& blocked.includes("page_dialog") && (await log()).endsWith("confirm:true "), `${JSON.stringify(confirmed.dialog)}; ${blocked}`);

	const { cursor: before } = await call("watch");
	await click("Save");
	const settled = await call("settle", { cursor: before });
	const failed = settled.requests?.find((r) => r.url.endsWith("/api/save"));
	step("settle reports the request an action started", failed?.method === "POST" && failed.status === 500, JSON.stringify(settled.requests));

	const { cursor: beforeExport } = await call("watch");
	await click("Export");
	const exported = (await call("settle", { cursor: beforeExport })).downloads;
	step("settle reports the download an action started", exported?.length === 1 && exported[0].name === "exported.json" && exported[0].url === `${site.url}items.json`, JSON.stringify(exported));

	const { from, to } = await aim("drag", { from: { ref: refs.Card }, to: { ref: refs["Drop zone"] } });
	const moves = Array.from({ length: 8 }, (_, i) => ({ kind: "move", x: from.x + (to.x - from.x) * (i + 1) / 8, y: from.y + (to.y - from.y) * (i + 1) / 8 }));
	await call("input", { steps: [{ kind: "move", ...from }, { kind: "down", ...from, ...primary }, ...moves, { kind: "pause", ms: 100 }, { kind: "up", ...to, ...primary }] });
	const dropped = await until("the native drop", async () => (await log()).includes("drop:card") || undefined, 3_000).catch(() => false);
	step("native mouse input drives an HTML5 drag and drop", dropped, await log());

	// A trusted click gives the page user activation, which lets its leave-page question show.
	await click("Guard");
	const leaving = Date.now();
	const left = await call("navigateTab", { to: { url: `${site.url}extract` } }).then((tab) => `went to ${tab.url}`, (error) => error.message.split("\n")[0]);
	const waited = Date.now() - leaving;
	await call("answerDialog", { accept: true });
	const arrived = await until("the navigation after leaving", async () => nativeTab.url().endsWith("/extract") || undefined, 5_000).catch(() => false);
	step("a leave-page question ends tab_navigate's wait, and answering it lets the navigation go on", left.includes("page_dialog") && waited < 5_000 && arrived, `${left} after ${waited} ms`);

	await nativeTab.goto(`${site.url}inspect-csp`);
	await call("watch", { native: true });
	const evaluated = await call("evaluate", { code: "return [document.title, document.querySelectorAll('#inside')] // done" });
	step("page code runs through the debugger where the page's policy forbids it", evaluated.value === '["Inspect fixture",["<button id=\\"inside\\">Inside</button>"]]', JSON.stringify(evaluated));

	await nativeTab.goto(`${site.url}scroll`);
	await nativeTab.bringToFront();
	const pane = (await page("inspect", { selector: "#pane" })).elements[0].ref;
	const wheel = await aim("scroll", { at: { ref: pane }, pixels: 150, receiptId: "wheel" });
	await call("input", { steps: [{ kind: "move", ...wheel.at }, { kind: "wheel", ...wheel.at, deltaY: wheel.deltaY }] });
	const { scrolled } = await page("changes", { receiptId: "wheel" });
	const pageY = await nativeTab.evaluate(() => scrollY);
	step("a native wheel scrolls the list under it, not the page, and the receipt says where it stopped",
		wheel.deltaY === 150 && /^Scrolled div "Messages" \(.+\) down 150 px/.test(scrolled) && pageY === 0 && (await nativeTab.$eval("#log", (p) => p.textContent)).includes("wheel:true"),
		`${scrolled}; page at ${pageY}`);

	const hidden = await evaluateIn(engine, `oshawott.browser("openTab", ${JSON.stringify({ url: `${site.url}drawn`, active: false, native: true })})`);
	const drawn = await until("the background page drawn", async () => {
		const { lines } = await callPage(engine, hidden.tabId, "outline", {});
		return lines.includes("Drawn in a frame") && lines.join(" ");
	}, 3_000).catch(() => "nothing");
	const hiddenShot = await evaluateIn(engine, `oshawott.browser("capture", { tabId: ${hidden.tabId}, native: true })`);
	step("a tab opened in the background draws its page and gives a screenshot", hidden.active === false && drawn !== "nothing" && hiddenShot.dataUrl.length > 1_000, `${drawn}; ${hiddenShot.dataUrl.length} chars`);
	await evaluateIn(engine, `oshawott.browser("closeTab", { tabId: ${hidden.tabId} })`);

	await nativeTab.bringToFront();
	const behind = await evaluateIn(engine, `oshawott.browser("openTab", ${JSON.stringify({ url: `${site.url}native`, active: false, native: true })})`);
	const onBehind = (method, args = {}) => evaluateIn(engine, `oshawott.browser(${JSON.stringify(method)}, ${JSON.stringify({ tabId: behind.tabId, ...args })})`);
	const link = (await callPage(engine, behind.tabId, "outline", {})).elements.find((e) => e.name === "Popup").ref;
	const openTabs = () => panel.evaluate(async () => (await chrome.tabs.query({})).map(({ id }) => id));
	const known = await openTabs();
	const { aim: linkAim } = await callPage(engine, behind.tabId, "click", { at: { ref: link }, ...plainClick, native: true, receiptId: "popup" });
	await onBehind("input", { steps: press(linkAim.at) });
	const tabIds = await until("the popup", async () => {
		const more = (await openTabs()).filter((id) => !known.includes(id));
		return more.length ? more : undefined;
	});
	const inFront = () => panel.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id);
	const stolen = await inFront() !== nativeId;
	const adopted = await evaluateIn(engine, `oshawott.browser("adoptTabs", ${JSON.stringify({ opener: behind.tabId, tabIds, group: behind.groupId, front: nativeId })})`);
	const popup = await panel.evaluate(async (id) => {
		const { groupId, mutedInfo } = await chrome.tabs.get(id);
		return { groupId, muted: mutedInfo.muted };
	}, tabIds[0]);
	const kept = await inFront() === nativeId;
	await panel.evaluate((id) => chrome.tabs.update(id, { active: true }), tabIds[0]);
	const audible = await until("the shown tab's sound", () => panel.evaluate(async (id) => (await chrome.tabs.get(id)).mutedInfo.muted === false || undefined, tabIds[0]), 3_000).catch(() => false);
	step("a popup of a background tab joins its group in silence, leaves the user's tab in front, and sounds once shown",
		adopted.tabs.length === 1 && popup.groupId === behind.groupId && popup.muted && kept && audible, `${JSON.stringify(popup)}; the browser ${stolen ? "had" : "had not"} brought it to the front; ${audible}`);
	for (const tabId of [behind.tabId, ...tabIds]) await onBehind("closeTab", { tabId });
	await nativeTab.bringToFront();

	const shot = await call("capture", { native: true });
	await evaluateIn(engine, `oshawott.browser("releaseNative", {})`);
	// Puppeteer is attached to every tab too, so ask whether this extension still is.
	const released = await evaluateIn(worker, `chrome.debugger.detach({ tabId: ${nativeId} }).then(() => false, () => true)`);
	step("CDP screenshots, then the debugger detaches on release", shot.dataUrl.startsWith("data:image/") && released, `${shot.dataUrl.length} chars`);

	await nativeTab.goto(`${site.url}native`);
	const plain = Object.fromEntries((await page("outline", {})).elements.map((e) => [e.name, e.ref]));
	const { cursor: watched } = await call("watch");
	await page("click", { at: { ref: plain.Save }, ...plainClick, ...withEvents });
	const watchedRequests = (await call("settle", { cursor: watched })).requests;
	step("without the debugger, webRequest reports the request an action started", watchedRequests?.length === 1 && watchedRequests[0].status === 500, JSON.stringify(watchedRequests));
} catch (error) {
	const panel = (await browser.pages()).find((p) => p.url().endsWith("/panel.html"));
	if (panel) {
		await panel.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
		console.error("  [panel text]", await panel.evaluate(() => document.body.innerText).catch(() => ""));
	}
	throw error;
} finally {
	await downloadSession?.detach().catch(() => {});
	await browser.close();
	site.close();
}
finish();
