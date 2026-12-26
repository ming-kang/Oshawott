import { ext } from "../../platform/webext.ts";
import { testAttachmentComposer } from "./attachments.ts";
import { newChat } from "./chats.ts";
import { click, until } from "./dom.ts";
import { testFramedPage } from "./framed.ts";
import { testLocalFilePage } from "./local-file.ts";
import { type PageCall, pageActions } from "./page-call.ts";
import { testPageTools } from "./page-tools.ts";
import { testToolCards } from "./tool-cards.ts";
import { testMarkdown } from "./markdown.ts";
import { closeFile, openFile, testWorkspace } from "./workspace.ts";

type Step = { name: string; ok: boolean; detail?: string };

export async function selftest(origin: string, panelTests: (origin?: string) => Promise<Step[]>) {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail?: string) => steps.push({ name, ok, ...(detail ? { detail } : {}) });
	const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
	const capture = (ext.tabs as unknown as { captureVisibleTab?(): Promise<string> }).captureVisibleTab;
	const shot = () => capture?.call(ext.tabs).catch(() => undefined);
	const listed = (path: string) => document.querySelector(`#entries .entry[data-path="/workspace/${path}"]`);
	const download = async (path: string) => {
		await openFile(path);
		const original = URL.createObjectURL;
		let blob: Blob | undefined;
		try {
			URL.createObjectURL = (object) => {
				if (object instanceof Blob) blob = object;
				return original.call(URL, object);
			};
			click('#file [data-action="download"]');
			return await until(() => blob);
		} finally {
			URL.createObjectURL = original;
			await closeFile();
		}
	};
	let workspaceScreenshot: string | undefined;
	try {
		click("#settings-toggle");
		const providers = await until(() => {
			const ids = all(".provider[data-provider]").map((row) => row.dataset.provider!);
			return ids.length ? ids : undefined;
		});
		click("#settings-back");
		step("panel ↔ Engine over a Port", providers.includes("demo") && !providers.includes("anthropic"), providers.join(", "));

		const background = (await (ext.runtime as unknown as { getBackgroundPage(): Promise<Window> }).getBackgroundPage()) as Window & {
			oshawott: {
				page: PageCall;
				browser(method: string, args: object): Promise<any>;
				pdf(data: number[]): Promise<{ read: { text: string }[] }>;
				codemode(code: string): Promise<{ ok: boolean; value?: unknown; output?: { text?: string }[] }>;
			};
		};
		const target = (await ext.tabs.query({})).find((t) => t.url?.startsWith(origin));
		const chip = await until(() => document.querySelector("#tab-chip .name")?.textContent);
		const { page: call } = background.oshawott;
		const page = (method: string, args: object) => call(target!.id!, method, args);
		const act = pageActions(page);
		const snap = await page("outline", {});
		const input = snap.elements.find((e: { role: string }) => e.role === "textbox");
		const button = snap.elements.find((e: { name: string }) => e.name === "Go");
		step(
			"page_snapshot via Broker injection",
			snap.title === "Oshawott test page" && !!input && !!button,
			`${snap.elements.length} elements; panel targets “${chip}”`,
		);
		await act.type(input.ref, "otters");
		await act.click(button.ref);
		const after = await page("outline", {});
		step("page_type + page_click act on the page", after.lines.includes("searched: otters"), after.lines.at(-1));
		const active = (await ext.tabs.get(target!.id!)).active;
		const { dataUrl } = await background.oshawott.browser("capture", { tabId: target!.id! });
		step("page_screenshot pictures the target tab", dataUrl.startsWith("data:image/"), `${active ? "active" : "background"} tab; ${dataUrl.length} chars`);
		const native = new URL("/native", origin).href;
		const saving = await ext.tabs.create({ url: native, active: false });
		try {
			// A new tab reports a complete about:blank before its URL loads.
			await until(async () => {
				const now = await ext.tabs.get(saving.id!);
				return now.url === native && now.status === "complete";
			});
			const save = (await call(saving.id!, "outline", {})).elements.find((e: { name: string }) => e.name === "Save").ref;
			const { cursor } = await background.oshawott.browser("watch", { tabId: saving.id! });
			await pageActions((method, args) => call(saving.id!, method, args)).click(save);
			const { requests } = await background.oshawott.browser("settle", { tabId: saving.id!, cursor });
			step("webRequest reports the request an action started", requests?.length === 1 && requests[0].status === 500, JSON.stringify(requests));
			const evaluate = (code: string) => background.oshawott.browser("evaluate", { tabId: saving.id!, code });
			const ran = [await evaluate("return [typeof log, await document.querySelector('#save')]"), await evaluate("log.nothing.here"), await evaluate("location.href = '/inspect-csp'")];
			await until(async () => {
				const now = await ext.tabs.get(saving.id!);
				return now.url?.endsWith("/inspect-csp") && now.status === "complete";
			});
			ran.push(await evaluate("return 1"));
			step("page code runs in the page's own world and tells what it returned or threw, or that the page's policy forbids it",
				/^\["function","<button id=/.test(ran[0].value) && /^TypeError: /.test(ran[1].error) && !ran[2].error && /security policy/.test(ran[3].error), JSON.stringify(ran));
		} finally {
			await ext.tabs.remove(saving.id!);
		}

		steps.push(...await testPageTools(origin, call));
		steps.push(...await testLocalFilePage(origin, call));

		const reportBytes = new Uint8Array(await (await fetch(`${origin}/report.pdf`)).arrayBuffer());
		const pdf = await background.oshawott.pdf([...reportBytes]);
		step("a Worker reads the text of a PDF that relies on predefined character maps", pdf.read[0]?.text === "中文文本", JSON.stringify(pdf));
		const run = await background.oshawott.codemode("text('hi from QuickJS'); return [1, 2, 3].map((n) => n * n)");
		step("code mode runs in a Worker", run.ok && JSON.stringify(run.value) === "[1,4,9]", `${JSON.stringify(run.value)} ${run.output?.[0]?.text ?? ""}`);

		const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
		prompt.value = "What is on this page?";
		prompt.dispatchEvent(new Event("input"));
		await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
		click("#send");
		const heading = await until(
			() => (document.querySelector(".msg.assistant[data-live]") ? undefined : all(".msg.assistant .md :is(h2, h3)").at(-1)?.textContent),
			30_000,
		);
		const tool = document.querySelector<HTMLElement>('.tool[data-tool="page_snapshot"]');
		step(
			"prompt → page_snapshot on the tab → answer streamed into the panel",
			heading === "Oshawott test page" && tool?.dataset.status === "done",
			`“${heading}”; tool ${tool?.dataset.status}: ${tool?.querySelector(".tool-meta")?.textContent ?? ""}`,
		);

		prompt.value = `Download and measure ${origin}/items.json`;
		prompt.dispatchEvent(new Event("input"));
		await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
		click("#send");
		click("#workspace-tab");
		await until(() => document.body.dataset.busy === "false" && all('.tool[data-tool="fetch"][data-status="done"], .tool[data-tool="codemode"][data-status="done"]').length === 2, 30_000);
		await until(() => listed("items.json") && listed("items.json.stats.json"));
		step("fetch → Code Mode file read/write → workspace refresh", true);

		const file = await download("items.json");
		const downloaded = await file.text();
		step("the panel reads a file the Engine wrote and downloads it as an octet-stream Blob", file.type === "application/octet-stream" && JSON.parse(downloaded).items.join(",") === "1,2,3", `${file.size} bytes`);
		workspaceScreenshot = await shot();

		click("#chat-tab");
		click(".md-file-open");
		await until(() => document.querySelector('#file[data-path="/workspace/items.json"] .file-preview[data-status="text"]'));
		step("a file link in an answer opens that file's preview", true);
		await closeFile();
		document.querySelector<HTMLDetailsElement>('.tool[data-tool="fetch"]')!.open = true;
		(await until(() => document.querySelector<HTMLElement>('.tool[data-tool="fetch"] [data-file-action="open"]'))).click();
		await until(() => document.querySelector('#file[data-path="/workspace/items.json"] .file-preview[data-status="text"]'));
		step("a tool card opens the file it saved", true);
		await closeFile();
		steps.push(...await testWorkspace());
		steps.push(...await testAttachmentComposer());
		const reopened = window.open(ext.runtime.getURL("panel.html"), "_blank");
		try {
			await until(() => {
				try {
					return reopened?.document.querySelectorAll(".msg.user .user-attachment").length === 3 || undefined;
				} catch {
					return undefined;
				}
			});
			step("a reopened Firefox Panel restores attachment history", true);
		} catch (error) {
			step("a reopened Firefox Panel restores attachment history", false, String(error));
		} finally {
			reopened?.close();
		}
		steps.push(...await testToolCards(), ...await testMarkdown(origin), ...await panelTests(origin));

		steps.push(...await testFramedPage(origin));

		const fresh = async (text: string) => {
			await newChat();
			await until(() => !document.querySelector(".msg.user"));
			prompt.value = text;
			prompt.dispatchEvent(new Event("input"));
			await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
			click("#send");
			await until(() => document.querySelector(".msg.user"));
		};
		await fresh(`Download ${origin}/large.json`);
		click("#workspace-tab");
		await until(() => document.body.dataset.busy === "false" && document.querySelector('.tool[data-tool="codemode"][data-status="done"]') && listed("large.json.stats.json"), 30_000);
		const large = await (await download("large.json")).text();
		const measured = JSON.parse(await (await download("large.json.stats.json")).text());
		step("Code Mode reads a >1M-character single line in chunks, without the preview limit", large.length > 1_000_000 && JSON.parse(large).ending === "complete" && measured.characters === large.length && measured.firstLine.length <= 160, `${measured.characters} characters`);
		const before = all("#entries .entry").length;
		click("#chat-tab");
		for (const [method, path] of [["GET", "redirect-302"], ["POST", "redirect-307"]]) {
			await fresh(`${method === "POST" ? "POST" : "Download"} ${origin}/${path}`);
			const error = await until(() => {
				const card = document.body.dataset.busy === "false" ? document.querySelector<HTMLDetailsElement>('.tool[data-tool="fetch"][data-status="error"]') : null;
				if (!card) return undefined;
				card.open = true;
				return card.querySelector(".tool-body")?.textContent || undefined;
			}, 20_000);
			click("#workspace-tab");
			step(`${method} ${path} refused without saving`, error.includes("Only redirects to the https or www form") && all("#entries .entry").length === before);
			click("#chat-tab");
		}
	} catch (error) {
		step("self-test", false, String(error));
	}
	const screenshot = await shot();
	await fetch(`${origin}/report`, { method: "POST", body: JSON.stringify({ steps, screenshot, workspaceScreenshot }) });
}
