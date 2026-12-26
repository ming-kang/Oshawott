import { ext } from "../../platform/webext.ts";
import { type PageCall, pageActions } from "./page-call.ts";

type Step = { name: string; ok: boolean; detail?: string };

export async function testPageTools(origin: string, call: PageCall): Promise<Step[]> {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail?: string) => steps.push({ name, ok, ...(detail ? { detail } : {}) });
	const base = origin.replace(/\/$/, "");
	let tabId: number | undefined;
	const page = (method: string, args: object) => call(tabId!, method, args);
	const act = pageActions(page);
	const rejection = (given: Promise<unknown>) => given.then(() => "", (error: unknown) => String((error as Error)?.message ?? error).split("\n")[0]!);
	const visit = async (path: string) => {
		const url = `${base}${path}`;
		let listener: Parameters<typeof ext.tabs.onUpdated.addListener>[0] | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await new Promise<void>((resolve, reject) => {
				listener = (id, change, tab) => {
					if (id === tabId && change.status === "complete" && tab.url === url) resolve();
				};
				ext.tabs.onUpdated.addListener(listener);
				timer = setTimeout(() => reject(new Error(`${url} did not load`)), 15_000);
				void ext.tabs.update(tabId!, { url }).catch(reject);
			});
		} finally {
			clearTimeout(timer);
			if (listener) ext.tabs.onUpdated.removeListener(listener);
		}
	};
	const text = async () => (await page("outline", {})).lines.join("\n") as string;
	const button = (snapshot: { elements: { ref: string; name: string }[] }, name: string) => snapshot.elements.find((each) => each.name === name)!.ref;
	const counter = async () => (await page("inspect", { selector: "#n", include: ["html"] })).elements[0].html as string;

	try {
		tabId = (await ext.tabs.create({ url: "about:blank", active: false })).id;
		await visit("/signed-in");
		const request = (path: string, more: object = {}) => page("fetch", { origin: base, url: path.startsWith("/") ? `${base}${path}` : path, method: "GET", ...more });
		// In Chromium the calls go through CDP, which returns bytes as an object of indexes.
		const bytes = async (path: string, more?: object) => Uint8Array.from(Object.values<number>((await request(path, more)).body));
		const json = async (path: string, more?: object) => JSON.parse(new TextDecoder().decode(await bytes(path, more)));
		const [asUser, posted] = [await json("/api/me"), await json("/api/me", { method: "POST", body: "{}" })];
		step("a page request carries the user's login and the site's own origin, past a fetch the page replaced",
			asUser.cookie === "login=ann" && posted.cookie === "login=ann" && posted.method === "POST" && posted.origin === base, JSON.stringify([asUser, posted]));
		const binary = await bytes("/api/bytes");
		step("a page request returns binary bytes unchanged", binary.length === 256 && binary.every((byte, index) => byte === index), `${binary.length} bytes`);
		const elsewhere = base.replace("127.0.0.1", "localhost");
		const [redirected, crossed] = [await request("/leave-302"), await request(`${elsewhere}/redirect-target`)];
		step("a page request goes to no other site, also when redirected there", [redirected, crossed].every(({ failed }) => failed?.includes("does not say why")), JSON.stringify([redirected, crossed]));
		step("a page request is refused once the tab has left the site", (await rejection(page("fetch", { origin: elsewhere, url: `${elsewhere}/api/me`, method: "GET" }))).includes("the tab has left"));

		await visit("/inspect");
		const full = await text();
		const shows = (...lines: string[]) => full.includes(lines.join("\n"));
		step("a table and an ARIA grid read as rows of cells, without the hidden ones", shows("Scores", "Name | Score", "row 0 | 0", "row 1 | 1") && shows("row 59 | 59") && !full.includes("hidden row") && shows("aria-cell"));
		step("lists read as items, nested as they are", shows("- Apple", "  - Green", "- Pear") && !full.includes("Hidden"), full.slice(full.indexOf("- Apple"), full.indexOf("- Pear")));

		const scoped = await page("outline", { selector: "#scope" });
		step("a selector snapshot returns only its subtree", scoped.lines.join("|") === `## Inside region|button "Inside" [${scoped.elements[0]?.ref}]|Key|scoped-cell` && scoped.elements.length === 1, scoped.lines.join("|"));
		const byRef = await page("inspect", { selector: "#scope", include: ["box"] });
		const refScoped = await page("outline", { ref: byRef.elements[0].ref });
		step("a ref snapshot returns only its subtree", refScoped.lines.join() === scoped.lines.join() && full.includes("Outside region"));

		await act.click(button(await page("outline", {}), "Add"));
		const dynamic = (await page("inspect", { selector: "#dyn" })).elements[0];
		step("page_inspect reads a dynamic element", dynamic?.attributes["data-x"] === "made" && dynamic.styles.color === "rgb(1, 2, 3)" && dynamic.box.height === 30 && dynamic.html.includes("made") && dynamic.visible === true, JSON.stringify(dynamic?.box));
		const custom = (await page("inspect", { selector: "#dyn", include: ["styles"], styles: ["height"] })).elements[0];
		step("page_inspect returns only the requested parts", Object.keys(custom.styles).join() === "height" && custom.html === undefined && custom.attributes === undefined && custom.box === undefined);
		const long = await page("inspect", { selector: "#long", maxHtml: 100 });
		step("page_inspect truncates long HTML and attributes", long.elements[0].html.length === 100 && long.elements[0].attributes["data-long"].length === 500 && long.truncated === true);
		const many = await page("inspect", { selector: ".many", include: ["box"] });
		step("page_inspect bounds the elements returned", many.matched === 30 && many.elements.length === 5 && many.truncated === true, `${many.elements.length} of ${many.matched}`);
		const password = await page("inspect", { selector: "#login" });
		const field = await page("inspect", { selector: "#pw" });
		const leaked = ["hunter2", "template-secret", "nested-secret"].filter((secret) => JSON.stringify([password, field]).includes(secret));
		step("page_inspect redacts password values, also inside templates", !leaked.length && password.elements[0].html.includes("[redacted]") && field.elements[0].attributes.value === "[redacted]", leaked.join());
		const named = await page("inspect", { selector: "#named", include: ["attributes"] });
		step("page_inspect leaves out overlong attribute names", Object.keys(named.elements[0].attributes).join() === "id" && named.truncated === true && JSON.stringify(named).length < 2_000);
		step("page_inspect refuses an invalid selector", (await rejection(page("inspect", { selector: "[" }))).includes("Invalid CSS selector"));
		const insideScope = await page("inspect", { ref: byRef.elements[0].ref, selector: "button", include: ["html"] });
		const noMatch = await page("inspect", { selector: "article[data-absent]" });
		step("page_inspect scopes a selector by ref and returns an empty list on no match",
			insideScope.matched === 1 && insideScope.elements[0].html.includes("Inside") && noMatch.matched === 0 && noMatch.elements.length === 0,
			JSON.stringify([insideScope.matched, noMatch.matched]));

		const first = await page("outline", {});
		const kept = button(first, "Count");
		const second = await page("outline", {});
		await page("outline", { selector: "#scope" });
		await act.click(kept);
		step("later and narrower snapshots keep earlier refs", (await counter()).includes(">1<"));
		const inspected = (await page("inspect", { selector: "#count", include: ["box"] })).elements[0].ref;
		await act.click(inspected);
		step("a ref from page_inspect works with the other page tools", (await counter()).includes(">2<"));
		await act.click(button(second, "Hash"));
		await act.click(button(second, "Count"));
		step("a fragment change keeps refs", (await counter()).includes(">3<"));
		await act.click(button(second, "Bounce"));
		await act.click(button(second, "Count"));
		await act.click(button(second, "Route"));
		await act.click(button(second, "Count"));
		step("navigation within the document keeps refs", (await counter()).includes(">5<"), await counter());
		const reused = await rejection(act.click(button(second, "Route")));
		step("an element that became something else is not acted on unawares", reused.includes('was button "Route" and is now button "Routed"'), reused);

		const beforeLoad = button(await page("outline", {}), "Count");
		await visit("/inspect");
		await page("outline", {});
		const reloadError = await rejection(act.click(beforeLoad));
		step("a page load invalidates refs", reloadError.includes("from before this one loaded") && (await counter()).includes(">0<"), reloadError);

		await visit("/extract");
		const scope = (await page("inspect", { selector: "#results", include: ["box"] })).elements[0].ref;
		const cards = await page("extract", { selector: ".card", ref: scope, fields: {
			name: "h3", link: "a@href", price: ".price", image: "img@src", qty: "input@value", at: 'a[href*="@"]@href',
		} });
		const card = await page("inspect", { ref: cards.items[1]?.ref, include: ["attributes"] });
		step("page_extract reads fields of visible items in scope, with usable refs", cards.matched === 2 && JSON.stringify(cards.items.map((each: { fields: object }) => each.fields)) === JSON.stringify([
			{ name: "Otter plush", link: `${base}/item/1`, price: "$12", image: `${base}/img/1.png` },
			{ name: "River stone", link: `${base}/item/2?by=a@b`, qty: "3", at: `${base}/item/2?by=a@b` },
		]) && card.elements[0]?.tag === "li", JSON.stringify(cards.items));
		const capped = await page("extract", { selector: ".card", limit: 1 });
		const none = await page("extract", { selector: ".missing" });
		step("page_extract without fields reads item text and caps the items", capped.matched === 3 && capped.items.length === 1 && capped.items[0].text === "Otter plush $12" && capped.truncated === true
			&& none.matched === 0 && none.items.length === 0, JSON.stringify(capped.items));

		await visit("/feed");
		const feed = { selector: ".row", fields: { link: "@href", text: "" }, key: "link" };
		const [front] = await ext.tabs.query({ active: true, currentWindow: true });
		await ext.tabs.update(tabId!, { active: true });
		const whole = await page("extract", { ...feed, scroll: 50 }).finally(() => ext.tabs.update(front!.id!, { active: true }));
		await visit("/feed");
		const part = await page("extract", { ...feed, scroll: 50, limit: 20 });
		step("page_extract scrolls through a list that loads and reuses its rows, taking each item once",
			whole.ended === true && whole.items.map((each: { fields: { link: string } }) => each.fields.link).join() === Array.from({ length: 45 }, (_, i) => `${base}/post/${i}`).join()
			&& part.items.length === 20 && part.ended === false && part.truncated === true, JSON.stringify([whole.items.length, whole.ended, part.items.length, part.ended]));

		await visit("/actions");
		type Seen = { ref: string; role: string; name: string; value?: string; checked?: boolean; disabled?: boolean; expanded?: boolean; href?: string };
		const see = async () => (await page("outline", {})).elements as Seen[];
		const control = (elements: Seen[], name: string) => elements.find((each) => each.name === name)!;
		const logged = async () => (await page("inspect", { selector: "#log", include: ["html"] })).elements[0].html as string;
		let seen = await see();
		await act.click(control(seen, "Break").ref, { receiptId: "break" });
		const broke = await page("changes", { receiptId: "break" });
		step("an action's result reports what the page's scripts threw", broke?.errors?.length === 2 && broke.errors.some((each: string) => each.startsWith("TypeError"))
			&& broke.errors.includes("Unhandled rejection: Error: nope"), JSON.stringify(broke?.errors));
		step("a snapshot names controls by caption, label and image text", ["Size", "Query", "Search", "Picture link", "Agree", "Menu", "Rich"].every((name) => control(seen, name)), seen.map((each) => each.name).join("|"));
		step("a snapshot carries each control's state and never a password", control(seen, "Size").value === "Small" && control(seen, "Agree").checked === true
			&& control(seen, "Off").disabled === true && control(seen, "Menu").expanded === false && control(seen, "Picture link").href?.endsWith("#pic") === true
			&& !JSON.stringify(seen).includes("hunter2"), JSON.stringify(control(seen, "Size")));

		const typedIntoSelect = await rejection(act.type(control(seen, "Size").ref, "Medium"));
		await act.select(control(seen, "Size").ref, "Medium");
		const missing = await rejection(act.select(control(seen, "Size").ref, "Large"));
		step("page_select chooses an option and page_type leaves a dropdown intact", typedIntoSelect.includes("page_select") && missing.includes("Small | Medium")
			&& (await logged()).includes("select:m") && control(await see(), "Size").value === "Medium", `${typedIntoSelect} / ${missing}`);

		seen = await see();
		await act.click(control(seen, "Menu").ref);
		const disabled = await rejection(act.click(control(seen, "Off").ref));
		await act.click(control(seen, "Agree").ref);
		const afterClicks = await see();
		step("page_click presses and releases like a pointer, and refuses a disabled control", (await logged()).includes("pointerdown mousedown click")
			&& control(afterClicks, "Menu").expanded === true && control(afterClicks, "Agree").checked === false && disabled.includes("disabled"), disabled);

		await act.hover(control(afterClicks, "Hover me").ref);
		await act.type(control(afterClicks, "Query").ref, "otter", true);
		await act.press(control(afterClicks, "Keys").ref, "a", ["Shift"]);
		await act.press(control(afterClicks, "Keys").ref, "/", ["Control"]);
		await act.type(control(afterClicks, "Query").ref, "seal");
		await act.press(control(afterClicks, "Query").ref, "Enter");
		const actions = await logged();
		step("hover, typed Enter and key presses reach the page", actions.includes("hover") && actions.includes("submit:otter") && actions.includes("key:A:KeyA+shift") && actions.includes("key:/:Slash") && actions.includes("submit:seal"), actions);

		const secret = await act.type(control(afterClicks, "Secret").ref, "shh");
		step("page_type never returns what a password field holds", secret.value === undefined && !JSON.stringify(secret).includes("shh"), JSON.stringify(secret));

		await act.type(control(afterClicks, "Rich").ref, "new text");
		const rich = (await page("inspect", { selector: "#rich", include: ["html"] })).elements[0].html as string;
		step("page_type replaces the content of an editable element", rich.includes(">new text<"), rich);

		await act.click(control(afterClicks, "Later").ref);
		const arrived = await act.wait({ text: "Arrived" });
		const never = await act.wait({ selector: "#never" }, 200);
		const badSelector = await rejection(act.wait({ selector: "[" }));
		step("page_wait returns when the content arrives and reports a timeout", arrived.ok === true && never.ok === false && badSelector.includes("Invalid CSS selector"), `${arrived.detail} / ${never.detail}`);

		await visit("/nested");
		const nlog = async () => (await page("inspect", { selector: "#log", include: ["html"] })).elements[0].html as string;
		const nested = await page("outline", {});
		const nestedText = nested.lines.join("\n") as string;
		const deepRef = (name: string) => control(nested.elements as Seen[], name).ref;
		step("a snapshot reaches shadow roots and same-origin frames",
			control(nested.elements, "Shadow Open") && control(nested.elements, "Shadow Closed")
			&& control(nested.elements, "Frame field") && control(nested.elements, "Frame button")
			&& ["Shadowed words", "Sealed words", 'frame "Inner frame":\n  Frame words'].every((words) => nestedText.includes(words)),
			nested.elements.map((each: Seen) => each.name).join("|"));
		step("a snapshot excludes shadow styles and hidden content",
			!["private-css", "Hidden shadow child", "Hidden shadow host", "Hidden boxless child"].some((text) => nestedText.includes(text)), nestedText);
		step("a snapshot includes visible text from boxless shadow hosts and children",
			nestedText.includes("Boxless host words") && nestedText.includes("Boxless child words"), nestedText);

		await act.click(deepRef("Shadow Open"));
		await act.click(deepRef("Shadow Closed"));
		const shadowLog = await nlog();
		step("page_click reaches into shadow roots", shadowLog.includes("shadow:open") && shadowLog.includes("shadow:closed"), shadowLog);
		const typedFrame = await act.type(deepRef("Frame field"), "otter");
		step("page_type reaches a field inside a frame", typedFrame.value === "otter", JSON.stringify(typedFrame));

		const frameBox = (await page("inspect", { ref: deepRef("Frame button"), include: ["box"] })).elements[0].box;
		await act.clickAt({ x: frameBox.x + frameBox.width / 2, y: frameBox.y + frameBox.height / 2 });
		const frameText = await text();
		step("a frame element's box is in viewport coordinates and a coordinate click lands",
			frameBox.inViewport === true && frameText.includes("frame-clicked"), JSON.stringify(frameBox));

		await act.click(deepRef("Context"), { button: "right" });
		const ctxLog = await nlog();
		step("a right click fires contextmenu, not click", ctxLog.includes("ctx:menu") && !ctxLog.includes("ctx:click"), ctxLog);
		await act.click(deepRef("Dbl"), { count: 2 });
		step("a double click fires dblclick", (await nlog()).includes("dbl:dblclick"), await nlog());

		const reveal = deepRef("Reveal");
		const receiptId = crypto.randomUUID();
		await act.click(reveal, { receiptId });
		const otherReceiptId = crypto.randomUUID();
		await act.hover(deepRef("Attach"), { receiptId: otherReceiptId });
		const state = await page("changes", { ref: reveal, receiptId });
		const other = await page("changes", { receiptId: otherReceiptId });
		step("settled reports what an action revealed and the target's new state",
			/^menu: menuitem "Item A" \[/m.test(state?.appeared?.join("\n")) && state.appeared.some((line: string) => line.endsWith("reveal")) && state.target?.expanded === true &&
			other && !other.appeared?.some((line: string) => line.includes("Item A")), JSON.stringify({ state, other }));

		const attached = await act.upload(deepRef("Attach"), [{ name: "otter.txt", type: "text/plain", data: new TextEncoder().encode("otter") }]);
		const uploadLog = await nlog();
		step("upload attaches files to a file input", attached.detail.includes("otter.txt") && uploadLog.includes("files:otter.txt:5"), uploadLog);

		await visit("/scroll");
		const pane = (await page("inspect", { selector: "#pane" })).elements[0].ref;
		const inPane = await act.scroll({ at: { ref: pane }, pixels: 200 });
		const paneEnd = await act.scroll({ at: { ref: pane }, pixels: 5_000 });
		const onPage = await act.scroll({ pixels: 300 });
		step("page_scroll by pixels scrolls the list under it, says when it reaches the bottom, and the page under the viewport's middle",
			/^Scrolled div "Messages" \(.+\) down 200 px, to 200 of \d+ px\.$/.test(inPane.detail) && / to the bottom\.$/.test(paneEnd.detail)
			&& /^Scrolled the page down 300 px, to 300 of \d+ px\.$/.test(onPage.detail),
			[inPane.detail, paneEnd.detail, onPage.detail].join(" | "));

		await visit("/inspect-csp");
		const strict = await page("outline", { selector: "#scope" });
		const strictInspect = await page("inspect", { selector: "#inside" });
		step("page tools work under a strict CSP", strict.lines.includes("scoped-cell") && strictInspect.elements[0].tag === "button");
	} catch (error) {
		step("page tool scenario", false, String(error));
	} finally {
		if (tabId !== undefined) await ext.tabs.remove(tabId).catch(() => {});
	}
	return steps;
}
