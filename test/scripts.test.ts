import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { InlineCodemodeSandbox, loadQuickJSWasm } from "@earendil-works/pi-codemode";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import type { Dialog, Tab } from "../src/contracts/browser.ts";
import { DECLINED } from "../src/engine/approvals.ts";
import { scriptRuntimeExtension, sleepGlobal } from "../src/engine/codemode.ts";
import { until } from "./support/wait.ts";
import { type BrowserMembers, connectPanel, context, fakeBrowser, fakePage, linkTo, openEngine, serveBrowser, servePage, useModel } from "./support/world.ts";

const tab = (tabId: number, host: string): Tab => ({ tabId, windowId: 1, url: `https://${host}/`, title: host, active: tabId === 7 });

/** A chat on tab 7 whose model runs scripts; clicking `popup` opens a tab each time. */
async function fixture(browser: Partial<BrowserMembers> = {}) {
	const tabs = [tab(7, "example.com")];
	const clicks: string[] = [];
	const broker = await serveBrowser(fakeBrowser({
		listTabs: async () => tabs,
		activeTab: async () => tabs[0]!,
		getTab: async ({ tabId }) => tabs.find((each) => each.tabId === tabId) ?? null,
		activateTab: async ({ tabId }) => tabs.find((each) => each.tabId === tabId)!,
		adoptTabs: async ({ tabIds }) => ({ tabs: tabs.filter(({ tabId }) => tabIds.includes(tabId)) }),
		settle: async ({ tabId }) => ({ tab: tabs.find((each) => each.tabId === tabId)! }),
		...browser,
	}));
	const page = (tabId: number, frameId: number) => servePage(tabId, fakePage({
		click: async ({ at }) => {
			const ref = "ref" in at ? at.ref : "";
			clicks.push(ref);
			if (ref === "popup") tabs.push(tab(tabs.length + 7, `popup${tabs.length}.example`));
			return { done: { detail: "Clicked." } };
		},
	}), undefined, frameId);
	const faux = fauxProvider({ models: [{ id: "faux-1" }] });
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(faux.provider);
	const sandbox = new InlineCodemodeSandbox({ wasm: loadQuickJSWasm() });
	const engine = await openEngine(broker, {
		models, tab: async ({ tabId, frameId }) => linkTo(await page(tabId, frameId)),
		extensions: [createCodemodeExtension({ sandbox, globals: [sleepGlobal] }), scriptRuntimeExtension()],
	});
	const panel = await connectPanel(engine);
	await useModel(panel.settings, faux);
	const chat = await panel.chat(await panel.chats.createChat({}, context));
	let request = 0;
	const run = async (code: string, during?: () => Promise<void>): Promise<string> => {
		faux.setResponses([fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);
		const before = chat.view.value?.entries.length ?? 0;
		await chat.send({ text: "go", requestId: `r${++request}`, tabId: 7 }, context);
		await during?.();
		const entries = await until(() => {
			const entries = chat.view.value?.entries.slice(before) ?? [];
			const last = entries.at(-1)?.model?.[0] as { role?: string; stopReason?: string } | undefined;
			return last?.role === "assistant" && last.stopReason === "stop" ? entries : undefined;
		}, "the run after the script");
		const result = entries.find((entry) => entry.kind === "pi.tool-result")!.model![0] as unknown as { content: { text?: string }[] };
		return result.content.map(({ text = "" }) => text).join("").replace(/^Script (\w+)\nWall time .*\nOutput:\n/, "$1: ");
	};
	return {
		run, clicks, chat, settings: panel.settings,
		close: async () => {
			await panel.close();
			await engine.close();
			await broker.close(context);
		},
	};
}

test("a script's result names the tabs, dialog and downloads its actions left, though the script returns none of it", async () => {
	let dialog: Dialog | undefined;
	const f = await fixture({
		settle: async () => ({ tab: tab(7, "example.com"), ...(dialog ? { dialog, downloads: [{ name: "report.pdf", url: "https://example.com/report" }] } : {}) }),
		dialog: async () => dialog ?? null,
		answerDialog: async () => { dialog = undefined; return null; },
	});
	try {
		assert.equal(await f.run(`await tools.page_click({ at: "b1" }); return "ok";`), "completed: ok");

		const opened = await f.run(`await tools.page_click({ at: "popup" }); return "ok";`);
		assert.match(opened, /^completed: ok\n\nAfter the script, in the browser:\nOpened tab 8: "popup1\.example" https:\/\/popup1\.example\/ — not the target/);
		assert.match(await f.run(`await tools.page_click({ at: "popup" }); throw new Error("oops");`), /^failed: [^]*oops[^]*Opened tab 9: /);
		assert.equal(await f.run(`const { page } = await tools.page_click({ at: "popup" }); await tools.tab_activate({ tabId: page.newTabs[0].tabId }); return "ok";`), "completed: ok");

		dialog = { type: "confirm", message: "Sure?" };
		const asked = await f.run(`await tools.page_click({ at: "b1" }); return "ok";`);
		assert.match(asked, /started a download [^\n]*“report\.pdf”[^]*waits on a confirm dialog: “Sure\?”/);
		assert.doesNotMatch(await f.run(`await tools.page_click({ at: "b1" }); await tools.page_dialog({ accept: true }); return "ok";`), /waits on/);
	} finally { await f.close(); }
});

test("a script that leaves many tabs open is told so, with only the first ones listed", async () => {
	const f = await fixture();
	try {
		const result = await f.run(`for (let i = 0; i < 7; i++) await tools.page_click({ at: "popup" }); return "ok";`);
		assert.equal(result.match(/^Opened tab /gm)?.length, 5);
		assert.match(result, /…and 2 more tabs opened\.\n7 tabs this chat opened are still open/);
	} finally { await f.close(); }
});

test("a script that catches nested failures is told which calls failed, without repeating an uncaught script's own error", async () => {
	const f = await fixture();
	try {
		const caught = await f.run(`let n = 0; for (let i = 0; i < 4; i++) { try { await tools.tab_close({}); } catch { n++; } } return n;`);
		assert.match(caught, /^completed: 4/);
		assert.match(caught, /Nested tool calls that failed inside the script:\n- tab_close × 4: tab_close needs tabId/);

		const thrown = await f.run(`await tools.tab_close({}); return "unreachable";`);
		assert.match(thrown, /^failed: [^]*tab_close needs tabId/);
		assert.doesNotMatch(thrown, /Nested tool calls that failed/);
	} finally { await f.close(); }
});

test("a script that catches the block of an approved action whose tab moved to another site is told nothing was done", async () => {
	let host = "example.com";
	const now = () => tab(7, host);
	const f = await fixture({ listTabs: async () => [now()], activeTab: async () => now(), getTab: async () => now(), settle: async () => ({ tab: now() }) });
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		const result = await f.run(`try { await tools.page_click({ at: "b1" }); } catch {} return "ok";`, async () => {
			const [asked] = await until(() => f.chat.approvals.value.length ? f.chat.approvals.value : undefined, "the approval request");
			host = "elsewhere.example";
			await f.chat.decide({ id: asked!.id, decision: "allow" }, context);
		});
		assert.match(result, /- page_click: Tool call blocked: Nothing was done: the tab went to another site/);
		assert.deepEqual(f.clicks, []);
	} finally { await f.close(); }
});

test("scripts have a bounded journaled sleep instead of timers", async () => {
	const f = await fixture();
	try {
		const result = await f.run(`await sleep(10); try { await sleep(99_999); return "accepted"; } catch (error) { return typeof setTimeout + "|" + error.message; }`);
		assert.equal(result, "completed: undefined|sleep(ms) takes whole milliseconds from 0 to 30000.");
	} finally { await f.close(); }
});

test("once the user declines an action, the script's later ones neither run nor ask, and the model learns why", async () => {
	const f = await fixture();
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		const decide = async (decision: "allow" | "deny") => {
			const [asked] = await until(() => f.chat.approvals.value.length ? f.chat.approvals.value : undefined, "the approval request");
			await f.chat.decide({ id: asked!.id, decision }, context);
		};
		const caught = await f.run(`
			const errors = [];
			for (const at of ["b1", "b2", "b3"]) try { await tools.page_click({ at }); } catch (error) { errors.push(error.message); }
			const { title } = await tools.page_snapshot({});
			return [errors.length, errors[2], typeof title].join("|");`, () => decide("deny"));
		assert.ok(caught.startsWith("completed: 3|Tool call blocked: Not run: the user declined an earlier action of this script.|string"), caught);
		assert.ok(caught.endsWith(DECLINED), caught);
		assert.doesNotMatch(caught, /Nested tool calls that failed/);
		assert.deepEqual(f.clicks, []);

		const thrown = await f.run(`await tools.page_click({ at: "b1" });`, () => decide("deny"));
		assert.equal(thrown.split(DECLINED).length, 2, "said once");

		assert.equal(await f.run(`await tools.page_click({ at: "b1" }); return "ok";`, () => decide("allow")), "completed: ok", "another script may ask again");
		assert.deepEqual(f.clicks, ["b1"]);
	} finally { await f.close(); }
});
