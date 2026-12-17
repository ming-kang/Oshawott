import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import type { Storage } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import type { Dialog, InputStep, Tab } from "../src/contracts/browser.ts";
import type { ApprovalView } from "../src/contracts/chat.ts";
import type { Aimed } from "../src/contracts/page.ts";
import { DECLINED } from "../src/engine/approvals.ts";
import { ChatFiles, type FileBackend } from "../src/engine/files.ts";
import { readToolDetails } from "../src/tools/details.ts";
import { openFiles } from "./support/files.ts";
import { until } from "./support/wait.ts";
import {
	type BrowserMembers, connectPanel, context, fakeBrowser, linkTo, openEngine, type PageMembers, persistentStorage, serveBrowser, servePage, useModel,
} from "./support/world.ts";

type ToolResult = { role: "toolResult"; toolName: string; isError: boolean; details?: unknown; content: { type: string; text?: string }[] };

/** An Engine with a scripted model, a browser of `tabs` (the first is active) and one page that counts its clicks. */
async function fixture(tabs: Tab[], options: { browser?: Partial<BrowserMembers>; page?: Partial<PageMembers>; fetch?: typeof fetch; files?: FileBackend; storage?: Storage; vision?: false; now?: () => number } = {}) {
	const opened: string[] = [];
	const clicks: number[] = [];
	const broker = await serveBrowser(fakeBrowser({
		listTabs: async () => tabs,
		activeTab: async () => tabs[0] ?? null,
		getTab: async ({ tabId }) => tabs.find((tab) => tab.tabId === tabId) ?? null,
		openTab: async ({ url }) => {
			opened.push(url);
			return { tabId: 50, windowId: 1, url, title: "Opened", active: true };
		},
		settle: async ({ tabId }) => {
			const found = tabs.find((tab) => tab.tabId === tabId);
			if (!found) throw new Error(`tab ${tabId} gone`);
			return { tab: found };
		},
		...options.browser,
	}));
	const done = async () => ({ ok: true });
	const page = (tabId: number) => servePage(tabId, {
		page_snapshot: async () => ({ url: "https://example.com/", title: "Example", text: "", truncated: false, textOffset: 0, totalChars: 0, elements: [], elementsTruncated: false }),
		page_inspect: async () => ({ url: "https://example.com/", matched: 0, truncated: false, elements: [] }),
		page_extract: async () => ({ url: "https://example.com/", matched: 0, truncated: false, items: [] }),
		act: async ({ action }) => {
			if (action === "click") clicks.push(tabId);
			return { done: { ok: true } };
		},
		page_wait: done, field: async () => ({}),
		describe: async () => ({ role: "button", name: "Buy now" }),
		settled: async () => ({ url: "https://example.com/", title: "Example", opened: [], appeared: [], appearedMore: false }),
		viewport: async () => ({ width: 1280, height: 800, dpr: 1 }),
		upload: done,
		...options.page,
	});
	const faux = fauxProvider({ models: [{ id: "faux-1", name: "Faux", ...(options.vision === false ? { input: ["text"] as ["text"] } : {}) }] });
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(faux.provider);
	const open = async () => {
		const engine = await openEngine(broker, {
			models, files: options.files, storage: options.storage, tab: async (tabId) => linkTo(await page(tabId)), ...(options.fetch ? { fetch: options.fetch } : {}),
			...(options.now ? { now: options.now } : {}),
		});
		return { engine, panel: await connectPanel(engine) };
	};
	let { engine, panel } = await open();
	await useModel(panel.workspace, faux);
	const chatId = await panel.workspace.createChat({}, context);
	let chat = await panel.chat(chatId);
	let request = 0;
	/** Sends a prompt the model answers with one tool call. */
	const start = async (tool: string, args: Record<string, unknown>, tabId?: number) => {
		faux.setResponses([fauxAssistantMessage(fauxToolCall(tool, args as never), { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);
		await chat.send({ text: "go", requestId: `r${++request}`, ...(tabId === undefined ? {} : { tabId }) }, context);
	};
	/** Sends a prompt the model answers with one tool call, and returns that call's result once the run has ended. */
	const call = async (tool: string, args: Record<string, unknown>, tabId?: number, during?: () => Promise<void>) => {
		const before = chat.view.value?.entries.length ?? 0;
		await start(tool, args, tabId);
		await during?.();
		await until(() => {
			const entries = chat.view.value?.entries ?? [];
			const last = entries.at(-1)?.model?.[0] as { role?: string; stopReason?: string } | undefined;
			return entries.length > before && last?.role === "assistant" && last.stopReason === "stop" ? true : undefined;
		}, `the run after ${tool}`);
		const results = (chat.view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
		return results.at(-1)!.model![0] as unknown as ToolResult;
	};
	/** Waits for the pending approval and answers it. */
	const decide = async (decision: "allow" | "deny", check?: (asked: ApprovalView) => void) => {
		const [asked] = await until(() => chat.approvals.value.length ? chat.approvals.value : undefined, "the approval request");
		check?.(asked!);
		await chat.decide({ id: asked!.id, decision }, context);
	};
	return {
		get workspace() { return panel.workspace; },
		get chat() { return chat; },
		chatId, start, call, clicks, opened, decide, faux,
		/** Closes the Engine and opens another on the same storage, as when the browser recycles it. */
		restart: async () => {
			await panel.close();
			await engine.close();
			({ engine, panel } = await open());
			chat = await panel.chat(chatId);
		},
		close: async () => {
			await panel.close();
			await engine.close();
			await broker.close(context);
		},
	};
}

const tab = (tabId: number, host: string): Tab => ({ tabId, windowId: 1, url: `https://${host}/`, title: host, active: tabId === 7 });

test("a blocked page read waits for site access and resumes the same tool call", async () => {
	let grant!: () => void;
	const permission = new Promise<void>(resolve => { grant = resolve; });
	let waiting = false;
	let reads = 0;
	const f = await fixture([tab(7, "example.com")], {
		browser: { siteAccess: async () => { waiting = true; await permission; return null; } },
		page: { page_snapshot: async () => {
			reads++;
			return { url: "https://example.com/", title: "Example", text: "Granted page", truncated: false, textOffset: 0, totalChars: 12, elements: [], elementsTruncated: false };
		} },
	});
	try {
		const result = await f.call("page_snapshot", {}, 7, async () => {
			await until(() => waiting ? true : undefined, "the site access check");
			assert.equal(reads, 0);
			grant();
		});
		assert.equal(result.isError, false);
		assert.match(JSON.stringify(result.content), /Granted page/);
		assert.equal(reads, 1);
	} finally { grant(); await f.close(); }
});

test("inspect stores bounded previews without further truncating the model output", async () => {
	const elements = Array.from({ length: 20 }, (_, index) => ({
		ref: `e${index + 1}`, tag: "article", visible: true, truncated: true,
		attributes: { "data-large": "x".repeat(500), "data-label": `article-${index}` }, styles: { height: "100px" },
		html: `<article>${index}:${"z".repeat(20_000)}`.slice(0, 20_000),
	}));
	const f = await fixture([tab(7, "example.com")], {
		page: { page_inspect: async () => ({ url: "https://example.com/", matched: 21, truncated: true, elements }) },
	});
	try {
		const result = await f.call("page_inspect", { selector: "article", maxElements: 20, maxHtml: 20_000 }, 7);
		assert.equal(result.isError, false);
		const output = result.content[0]?.text ?? "";
		const serial = JSON.stringify(result.details);
		const bytes = Buffer.byteLength(serial);
		assert.ok(bytes < 12_000, `expected compact details, got ${bytes} bytes`);
		assert.ok(output.includes(elements[0]!.html), "the first raw HTML block is not clipped by the preview limit");
		assert.match(output, /"x{500}"/, "raw output still includes the oversized attribute");
		const details = readToolDetails(result.details, "page_inspect");
		assert.equal(details?.matched, 21);
		assert.equal(details?.elements.length, 20);
		assert.equal(details?.previewTruncated, true);
		const last = details?.elements.at(-1);
		assert.equal(last?.ref, "e20");
		assert.deepEqual(last?.attributes, { "data-label": "article-19" });
		assert.deepEqual(last?.styles, { height: "100px" });
		assert.match(last?.html ?? "", /^<article>19:z+…$/);
	} finally {
		await f.close();
	}
});

test("non-http(s) tabs refuse page tools", async () => {
	const f = await fixture([{ tabId: 7, windowId: 1, url: "chrome://settings/", title: "Settings", active: true }]);
	try {
		const result = await f.call("page_click", { ref: "e1" }, 7);
		assert.equal(result.isError, true);
		assert.match(JSON.stringify(result.content), /only on http, https, and local file pages/);
		assert.deepEqual(f.clicks, []);
	} finally {
		await f.close();
	}
});

test("an already open local file takes page tools but not navigation, and tracks a different file as a new target", async () => {
	const first = `file:///tmp/${encodeURIComponent("笔记 一")}.html`;
	const local = { tabId: 7, windowId: 1, url: first, title: "One", active: true };
	const snapshot = () => ({
		url: local.url, title: local.title, text: `Text of ${local.title}`, truncated: false,
		textOffset: 0, totalChars: 9, elements: [], elementsTruncated: false,
	});
	const f = await fixture([local], {
		page: {
			page_snapshot: async () => snapshot(),
			page_inspect: async () => ({ url: local.url, matched: 0, truncated: false, elements: [] }),
		},
	});
	try {
		const read = await f.call("page_snapshot", {}, 7);
		assert.equal(read.isError, false);
		assert.match(JSON.stringify(read.content), /Text of One/);
		assert.equal((await f.call("page_inspect", { selector: "main" }, 7)).isError, false);
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.workspace.preferences.value.confirmActions || undefined, "the preference");
		// A local file has no host: the approval names the file instead.
		const click = await f.call("page_click", { ref: "e1" }, 7, () => f.decide("allow", (asked) => assert.equal(asked.site, "笔记 一.html")));
		assert.equal(click.isError, false);
		assert.deepEqual(f.clicks, [7]);
		const navigation = await f.call("tab_navigate", { url: "file:///tmp/two.html" }, 7);
		assert.equal(navigation.isError, true);
		assert.match(JSON.stringify(navigation.content), /Only http and https/);

		local.url = "file:///tmp/two.html";
		local.title = "Two";
		const moved = await f.call("page_snapshot", {});
		assert.ok(JSON.stringify(moved.content).includes(`the target tab is now on file:///tmp/two.html (it was ${first})`));
	} finally {
		await f.close();
	}
});

test("a closed target tab falls back to the active tab, and a named tab that is gone is an error", async () => {
	const f = await fixture([tab(7, "example.com")]);
	try {
		// The chat's target is tab 99, which no longer exists.
		assert.equal((await f.call("page_click", { ref: "e1" }, 99)).isError, false);
		assert.deepEqual(f.clicks, [7]);
		const named = await f.call("page_click", { ref: "e1", tabId: 99 });
		assert.equal(named.isError, true);
		assert.match(JSON.stringify(named.content), /No tab 99/);
	} finally {
		await f.close();
	}
});

test("with confirmation on, unsafe page actions wait for allow/deny and refusals reach the model", async () => {
	const f = await fixture([tab(7, "example.com")]);
	try {
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.workspace.preferences.value.confirmActions || undefined, "the preference");
		const answer = (decision: "allow" | "deny", expectedClicks: number[]) => async () => {
			const [asked] = await until(() => f.chat.approvals.value.length ? f.chat.approvals.value : undefined, "the approval request");
			assert.deepEqual({ ...asked, id: "" }, { id: "", tool: "page_click", target: "Buy now (button)", site: "example.com", origin: "https://example.com" });
			assert.deepEqual(f.clicks, expectedClicks, "nothing is clicked while the request waits");
			await f.chat.decide({ id: asked!.id, decision }, context);
		};
		const denied = await f.call("page_click", { ref: "e1" }, 7, answer("deny", []));
		assert.equal(denied.isError, true);
		assert.ok(JSON.stringify(denied.content).includes(DECLINED));
		assert.deepEqual(f.clicks, []);
		const allowed = await f.call("page_click", { ref: "e1" }, 7, answer("allow", []));
		assert.equal(allowed.isError, false);
		assert.deepEqual(f.clicks, [7]);
		assert.deepEqual(allowed.details, { kind: "page_action", element: { role: "button", name: "Buy now" } });
		// A second action still asks: there is no per-chat sticky trust.
		assert.equal((await f.call("page_click", { ref: "e1" }, 7, answer("allow", [7]))).isError, false);
		assert.deepEqual(f.clicks, [7, 7]);
		// Reading a page never asks.
		assert.equal((await f.call("page_snapshot", {}, 7)).isError, false);
	} finally {
		await f.close();
	}
});

test("an action reports a navigation it caused and a receipt failure never fails the action", async () => {
	const moved = tab(7, "elsewhere.example");
	// The click navigates: the settle returns the new URL, so the result says where it went.
	const navigating = await fixture([tab(7, "example.com")], { browser: { settle: async () => ({ tab: moved }) } });
	try {
		const result = await navigating.call("page_click", { ref: "e1" }, 7);
		assert.equal(result.isError, false);
		assert.match(JSON.stringify(result.content), /Navigated to https:\/\/elsewhere\.example\//);
		assert.deepEqual(navigating.clicks, [7]);
	} finally {
		await navigating.close();
	}
	const broken = await fixture([tab(7, "example.com")], {
		browser: { settle: async () => { throw new Error("tab gone mid-navigation"); } },
	});
	try {
		const result = await broken.call("page_click", { ref: "e1" }, 7);
		assert.equal(result.isError, false);
		assert.deepEqual(broken.clicks, [7]);
	} finally {
		await broken.close();
	}
});

test("a receipt names elements that appeared, the target's new state and tabs the action opened", async () => {
	const foreign = tab(7, "example.com");
	const spawned = tab(50, "new.example");
	let showSpawned = false;
	const f = await fixture([foreign], {
		browser: {
			listTabs: async () => (showSpawned ? [foreign, spawned] : [foreign]),
			getTab: async ({ tabId }) => [foreign, spawned].find((each) => each.tabId === tabId) ?? null,
		},
		page: {
			act: async () => {
				showSpawned = true;
				return { done: { ok: true } };
			},
			settled: async () => ({
				url: "https://example.com/", title: "Example", opened: [],
				appeared: [{ ref: "abcd.e9", role: "menuitem", name: "Item A" }],
				appearedMore: false,
				target: { ref: "abcd.e1", role: "button", name: "Menu", expanded: true },
			}),
		},
	});
	try {
		const result = await f.call("page_click", { ref: "abcd.e1" }, 7);
		assert.equal(result.isError, false);
		const output = result.content.map((part) => part.text ?? "").join("\n");
		assert.match(output, /Now: \[abcd\.e1\] button "Menu" expanded=true/);
		assert.match(output, /Appeared:\n\[abcd\.e9\] menuitem "Item A"/);
		assert.match(output, /Opened tab 50: "new\.example" https:\/\/new\.example\/ — not the target; tab_activate it to work there\./);
		// A tab the action opened is this chat's now: closing it needs no approval while confirmation is off.
		assert.equal((await f.call("tab_close", { tabId: 50 })).isError, false);
		assert.equal(f.chat.approvals.value.length, 0);
	} finally {
		await f.close();
	}
});

test("page_upload sends a chat file's name, type and bytes to the page; a missing path never reaches it", async () => {
	const files = await openFiles();
	const uploads: { ref: string; files: { name: string; type: string; data: Uint8Array }[] }[] = [];
	const f = await fixture([tab(7, "example.com")], {
		files,
		page: { upload: async (args) => { uploads.push(args); return { ok: true }; } },
	});
	try {
		getOrThrow(await new ChatFiles(files, f.chatId).writeFile("docs/a.pdf", new Uint8Array([37, 80, 68, 70]), context));
		const result = await f.call("page_upload", { ref: "e1", paths: ["docs/a.pdf"] }, 7);
		assert.equal(result.isError, false);
		assert.equal(uploads.length, 1);
		assert.equal(uploads[0]!.ref, "e1");
		assert.deepEqual(
			uploads[0]!.files.map(({ name, type, data }) => ({ name, type, data: [...data] })),
			[{ name: "a.pdf", type: "application/pdf", data: [37, 80, 68, 70] }],
		);
		const missing = await f.call("page_upload", { ref: "e1", paths: ["nope.pdf"] }, 7);
		assert.equal(missing.isError, true);
		assert.equal(uploads.length, 1, "the page is never called for a missing file");
	} finally {
		await f.close();
	}
});

test("a user move of the target tab to another origin is noted once; the agent's own moves are silent", async () => {
	const target = tab(7, "example.com");
	const f = await fixture([target], {
		browser: {
			navigateTab: async ({ tabId, url }) => {
				if (url !== undefined) {
					target.url = url;
					target.title = new URL(url).host;
				}
				return { ...target };
			},
		},
	});
	try {
		// First call binds the origin without noting anything.
		assert.equal((await f.call("page_snapshot", {}, 7)).isError, false);
		target.url = "https://other.example/page";
		target.title = "other.example";
		const noted = await f.call("page_snapshot", {});
		assert.match(JSON.stringify(noted.content), /the target tab is now on https:\/\/other\.example \(it was https:\/\/example\.com\)/);
		const again = await f.call("page_snapshot", {});
		assert.doesNotMatch(JSON.stringify(again.content), /the target tab is now on/);
		// The agent's own navigation re-binds the origin: no note afterwards.
		assert.equal((await f.call("tab_navigate", { url: "https://agent.example/" })).isError, false);
		const quiet = await f.call("page_snapshot", {});
		assert.doesNotMatch(JSON.stringify(quiet.content), /the target tab is now on/);
	} finally {
		await f.close();
	}
});

test("navigating a named tab that is not the target leaves the chat's origin binding alone", async () => {
	const target = tab(7, "example.com");
	const other = tab(8, "other.example");
	const f = await fixture([target, other], {
		browser: {
			navigateTab: async ({ tabId, url }) => {
				const moved = [target, other].find((each) => each.tabId === tabId)!;
				if (url !== undefined) {
					moved.url = url;
					moved.title = new URL(url).host;
				}
				return { ...moved };
			},
		},
	});
	try {
		// The target's origin binds silently on first use.
		assert.equal((await f.call("page_snapshot", {}, 7)).isError, false);
		// Writing another tab's origin into the binding would warn falsely on the next target call.
		assert.equal((await f.call("tab_navigate", { tabId: 8, url: "https://elsewhere.example/" })).isError, false);
		const next = await f.call("page_snapshot", {});
		assert.doesNotMatch(JSON.stringify(next.content), /the target tab is now on/);
	} finally {
		await f.close();
	}
});

test("closing a foreign tab always asks; a tab this chat opened follows the confirmation switch", async () => {
	const closed: number[] = [];
	const foreign = tab(7, "example.com");
	const extra: Tab[] = [];
	const f = await fixture([foreign], {
		browser: {
			getTab: async ({ tabId }) => [foreign, ...extra].find((each) => each.tabId === tabId) ?? null,
			openTab: async ({ url }) => {
				const next = { tabId: 50 + extra.length, windowId: 1, url, title: "Opened", active: true };
				extra.push(next);
				return next;
			},
			closeTab: async ({ tabId }) => {
				closed.push(tabId);
				return null;
			},
		},
	});
	try {
		// confirmActions stays off, and still asks: tab 7 is not this chat's.
		await f.call("tab_close", { tabId: 7 }, 7, () => f.decide("allow"));
		assert.deepEqual(closed, [7]);
		// Tab 50 this chat opened (session matches) is closed without asking.
		assert.equal((await f.call("tab_open", { url: "https://new.example/" })).isError, false);
		assert.equal((await f.call("tab_close", { tabId: 50 })).isError, false);
		assert.deepEqual(f.chat.approvals.value.length, 0);
		assert.deepEqual(closed, [7, 50]);
	} finally {
		await f.close();
	}
});

test("a tab opened in an earlier browser session counts as foreign", async () => {
	const closed: number[] = [];
	const foreign = tab(7, "example.com");
	const extra: Tab[] = [];
	const state = { session: "one" };
	const f = await fixture([foreign], {
		browser: {
			getTab: async ({ tabId }) => [foreign, ...extra].find((each) => each.tabId === tabId) ?? null,
			openTab: async ({ url }) => {
				const next = { tabId: 50 + extra.length, windowId: 1, url, title: "Opened", active: true };
				extra.push(next);
				return next;
			},
			closeTab: async ({ tabId }) => {
				closed.push(tabId);
				return null;
			},
			session: async () => state.session,
		},
	});
	try {
		assert.equal((await f.call("tab_open", { url: "https://new.example/" })).isError, false);
		// The browser restarted: the stored session id no longer matches, so the tab is foreign again.
		state.session = "two";
		await f.call("tab_close", { tabId: 50 }, undefined, () => f.decide("allow"));
		assert.deepEqual(closed, [50]);
	} finally {
		await f.close();
	}
});

test("fetch asks before a non-GET request only when confirmation is on", async () => {
	const f = await fixture([tab(7, "example.com")], { fetch: async () => new Response("ok", { status: 200 }) });
	try {
		assert.equal((await f.call("fetch", { url: "https://api.example/data", method: "POST" })).isError, false);
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.workspace.preferences.value.confirmActions || undefined, "the preference");
		// GET and HEAD are reads: they never ask for themselves.
		assert.equal((await f.call("fetch", { url: "https://api.example/data" })).isError, false);
		assert.equal((await f.call("fetch", { url: "https://api.example/data", method: "HEAD" })).isError, false);
		await f.call("fetch", { url: "https://api.example/data", method: "POST" }, undefined, () =>
			f.decide("allow", (asked) => {
				assert.equal(asked.tool, "fetch");
				assert.equal(asked.target, "POST https://api.example/data");
				assert.equal(asked.site, "api.example");
				assert.equal(asked.origin, "https://api.example");
			}));
	} finally {
		await f.close();
	}
});

test("tab_open opens http(s) URLs directly when confirmation is off and asks only when confirmation is on", async () => {
	const f = await fixture([tab(7, "example.com")]);
	try {
		assert.equal((await f.call("tab_open", { url: "https://elsewhere.example/next" }, 7)).isError, false);
		const scheme = await f.call("tab_open", { url: "javascript:alert(1)" }, 7);
		assert.match(JSON.stringify(scheme.content), /Only http and https/);
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.workspace.preferences.value.confirmActions || undefined, "the preference");
		const refused = await f.call("tab_open", { url: "https://blocked.example/?q=secret" }, 7, async () => {
			const [asked] = await until(() => f.chat.approvals.value.length ? f.chat.approvals.value : undefined, "the approval request");
			assert.equal(asked!.target, "https://blocked.example/?q=secret");
			await f.chat.decide({ id: asked!.id, decision: "deny" }, context);
		});
		assert.equal(refused.isError, true);
		assert.deepEqual(f.opened, ["https://elsewhere.example/next"]);
	} finally {
		await f.close();
	}
});

test("site approval covers this origin only, including later calls, and expires on the next message", async () => {
	const f = await fixture([tab(7, "example.com"), { ...tab(8, "local"), url: "file:///tmp/example.com" }]);
	try {
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		const open = (url: string) => fauxToolCall("tab_open", { url });
		f.faux.setResponses([
			fauxAssistantMessage([open("https://example.com/a"), open("https://example.com/b"), open("http://example.com/")], { stopReason: "toolUse" }),
			fauxAssistantMessage(open("https://example.com/c"), { stopReason: "toolUse" }),
			fauxAssistantMessage(open("https://example.com:8080/"), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("page_click", { tabId: 8, ref: "e1" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("tab_close", { tabId: 7 }), { stopReason: "toolUse" }),
			fauxAssistantMessage("Done."),
		]);
		await f.chat.send({ text: "go", requestId: "batch" }, context);
		const pending = () => f.chat.approvals.value;
		await until(() => pending().length === 3, "three questions");
		const decide = async (tool: string, origin: string | undefined, decision: "allowSite" | "deny") => {
			const item = await until(() => pending().find((item) => item.tool === tool && item.origin === origin), `${tool} on ${origin}`);
			await f.chat.decide({ id: item.id, decision }, context);
		};
		await decide("tab_open", "https://example.com", "allowSite");
		await decide("tab_open", "http://example.com", "deny");
		await decide("tab_open", "https://example.com:8080", "deny");
		assert.deepEqual(f.opened.sort(), ["https://example.com/a", "https://example.com/b", "https://example.com/c"]);
		for (const tool of ["page_click", "tab_close"]) {
			await decide(tool, undefined, "allowSite");
			await decide(tool, undefined, "deny");
		}
		await until(() => f.workspace.chats.value[0]?.status === "idle", "run ended");
		assert.deepEqual(f.clicks, []);
		await f.call("tab_open", { url: "https://example.com/d" }, undefined, () => f.decide("deny"));
		assert.equal(f.opened.length, 3);
	} finally {
		await f.close();
	}
});

test("a fork has independent approvals, but its pending version shares the toolbar count", async () => {
	const badges: string[] = [];
	const f = await fixture([tab(7, "example.com")], { browser: { badge: async ({ text }) => { badges.push(text); return null; } } });
	try {
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await f.call("tabs_list", {});
		const open = (url: string) => fauxAssistantMessage(fauxToolCall("tab_open", { url }), { stopReason: "toolUse" });
		f.faux.setResponses([open("https://example.com/a"), open("https://other.example/"), open("https://example.com/b")]);
		await f.chat.send({ text: "first", requestId: "first" }, context);
		const question = await until(() => f.chat.approvals.value[0]);
		await f.chat.decide({ id: question.id, decision: "allowSite" }, context);
		await until(() => f.chat.approvals.value[0]?.origin === "https://other.example");
		const entry = f.chat.view.value!.entries.findLast((item) => item.model?.some((message) => message.role === "user"))!.id;
		const branch = await f.workspace.forkChat({ id: f.chatId, entry, text: "edit", requestId: "edit" }, context);
		await until(() => f.workspace.chats.value.filter((chat) => chat.status === "approval").length === 2, "both versions awaiting approval");
		await f.workspace.showVersion({ id: f.chatId }, context);
		await f.chat.reset(context);
		await until(() => f.workspace.chats.value.find((chat) => chat.id === f.chatId)?.status === "idle");
		assert.deepEqual(f.opened, ["https://example.com/a"]);
		assert.equal(badges.at(-1), "1");
		assert.ok(!badges.includes("2"));
		await f.workspace.deleteChat({ id: branch }, context);
		await until(() => badges.at(-1) === "", "deleting the group clears the badge");
	} finally {
		await f.close();
	}
});

test("a new queued message revokes site scope on parked questions, even after restart", async () => {
	const target = tab(7, "example.com");
	const f = await fixture([target], { storage: persistentStorage() });
	try {
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await f.start("page_click", { ref: "e1" }, 7);
		const question = await until(() => f.chat.approvals.value[0]);
		assert.equal(question.origin, "https://example.com");
		await f.chat.send({ text: "next", requestId: "queued", whenBusy: "followUp" }, context);
		await f.restart();
		const parked = await until(() => f.chat.approvals.value[0]);
		assert.equal(parked.origin, undefined);
		await f.chat.decide({ id: parked.id, decision: "allowSite" }, context);
		assert.equal(f.chat.approvals.value[0]?.id, question.id);
		target.url = "http://example.com/";
		await f.chat.decide({ id: parked.id, decision: "allow" }, context);
		await until(() => f.chat.view.value?.entries.some((entry) => entry.kind === "pi.tool-result"));
		assert.deepEqual(f.clicks, [], "a tab moved to a different origin while parked");
	} finally {
		await f.close();
	}
});

test("a waiting approval outlives a recycled Engine, and Stop withdraws one", async () => {
	const badges: string[] = [];
	let fail = true;
	const f = await fixture([tab(7, "example.com")], { storage: persistentStorage(), browser: {
		badge: async ({ text }) => {
			if (text && fail) {
				fail = false;
				throw new Error("injected badge failure");
			}
			badges.push(text);
			return null;
		},
	} });
	try {
		await until(() => badges.at(-1) === "", "startup clears stale badge");
		await f.workspace.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.workspace.preferences.value.confirmActions || undefined, "the preference");
		const asked = () => until(() => f.chat.approvals.value[0], "the approval request");
		const clicked = await f.call("page_click", { ref: "e1" }, 7, async () => {
			const before = await asked();
			await until(() => badges.at(-1) === "1", "badge recovered after a failed write");
			badges.length = 0;
			await f.restart();
			await until(() => badges.at(-1) === "1", "badge restored after restart");
			assert.deepEqual(await asked(), before, "the question is stored, not held by the Engine that asked it");
			assert.deepEqual(f.clicks, []);
			await f.chat.decide({ id: before.id, decision: "allow" }, context);
		});
		assert.equal(clicked.isError, false);
		assert.deepEqual(f.clicks, [7]);
		assert.equal(f.chat.approvals.value.length, 0);

		await f.start("page_click", { ref: "e1" }, 7);
		await asked();
		await f.chat.abort(context);
		await until(() => f.chat.approvals.value.length === 0 || undefined, "the question Stop withdrew");
		await until(() => badges.at(-1) === "", "badge cleared after Stop");

		const denied = await f.call("page_click", { ref: "e1" }, 7, async () => {
			const waiting = await asked();
			await f.workspace.setPreference({ key: "confirmActions", enabled: false }, context);
			await until(() => !f.workspace.preferences.value.confirmActions || undefined, "confirmation off");
			await f.chat.decide({ id: waiting.id, decision: "deny" }, context);
		});
		assert.equal(denied.isError, true, "the answer decides, though confirmation was turned off while it waited");
		assert.deepEqual(f.clicks, [7]);
	} finally {
		await f.close();
	}
});

const textOf = (result: ToolResult) => result.content.map((part) => part.text ?? "").join("\n");

// Each waits out a real timeout — a page frozen on a dialog gives no other sign — so they wait side by side.
describe("a page that stops answering", { concurrency: true }, () => {
	test("without the debugger, an action whose page stops answering ends with advice to ask the user, not a hang", async () => {
		let settledCalls = 0;
		const f = await fixture([tab(7, "example.com")], {
			page: {
				// The click handler called confirm(): the page's scripts, ours included, wait on the user. The Engine lets go of the call.
				act: (_args, ctx) => new Promise((_resolve, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(ctx.abortSignal?.reason))),
				settled: async () => {
					settledCalls++;
					return null;
				},
			},
		});
		try {
			await f.start("page_click", { ref: "e1" }, 7);
			const click = await until(() => {
				const results = (f.chat.view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
				return results.at(-1)?.model?.[0] as unknown as ToolResult | undefined;
			}, "the click to give up on the page", 20_000);
			assert.equal(click.isError, false);
			assert.match(textOf(click), /stopped answering.*dialog.*Ask the user/s);
			assert.equal(settledCalls, 0);
		} finally {
			await f.close();
		}
	});

	test("a read of a page that never answers fails in bounded time, with advice on the dialog it likely shows", async () => {
		const f = await fixture([tab(7, "example.com")], {
			// A confirm froze the page: its scripts, ours included, wait on the user. Letting go of the call the Engine drops
			// only spares closing the fake page's host a wait.
			page: { page_snapshot: (_args, ctx) => new Promise((_resolve, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(ctx.abortSignal?.reason))) },
		});
		try {
			await f.start("page_snapshot", {}, 7);
			const read = await until(() => {
				const results = (f.chat.view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
				return results.at(-1)?.model?.[0] as unknown as ToolResult | undefined;
			}, "the read to give up on the page", 25_000);
			assert.equal(read.isError, true);
			assert.match(textOf(read), /did not answer within 15 s.*dialog.*page_dialog/s);
		} finally {
			await f.close();
		}
	});
});

test("a long page_wait outlives a reload between its slices, and a first slice's error ends it at once", async () => {
	const slices: number[] = [];
	let outcomes: (() => { ok: boolean; detail?: string })[] = [];
	const f = await fixture([tab(7, "example.com")], {
		page: {
			page_wait: async ({ timeoutMs }) => {
				slices.push(timeoutMs ?? 0);
				return outcomes.shift()!();
			},
		},
	});
	try {
		outcomes = [
			() => ({ ok: false, detail: "\"Ready\" did not appear after 30000 ms." }),
			() => { throw new Error("the page reloaded"); },
			() => ({ ok: true, detail: "\"Ready\" is there." }),
		];
		const waited = await f.call("page_wait", { text: "Ready", timeoutMs: 600_000 }, 7);
		assert.equal(waited.isError, false);
		assert.match(textOf(waited), /"Ready\\" is there/);
		assert.equal(slices.length, 3);
		assert.ok(slices.every((ms) => ms <= 30_000), JSON.stringify(slices));

		outcomes = [() => { throw new Error("Invalid CSS selector: [["); }];
		const refused = await f.call("page_wait", { selector: "[[", timeoutMs: 600_000 }, 7);
		assert.equal(refused.isError, true);
		assert.match(textOf(refused), /Invalid CSS selector/);
		assert.equal(slices.length, 4);
	} finally {
		await f.close();
	}
});

test("a page_wait past ten minutes parks between looks, outlives an Engine restart, and ends when the page shows it", async () => {
	let clock = Date.now();
	let ready = false;
	const looks: number[] = [];
	let alarm: { active: boolean; at?: number } | undefined;
	const f = await fixture([tab(7, "example.com")], {
		now: () => clock,
		storage: persistentStorage(),
		browser: {
			armWake: async (wake) => {
				alarm = wake;
				return null;
			},
		},
		page: {
			page_wait: async ({ timeoutMs = 0 }) => {
				// The page watches as long as the slice lasts.
				clock += timeoutMs;
				looks.push(timeoutMs);
				return ready ? { ok: true, detail: "\"Ready\" is there." } : { ok: false, detail: `"Ready" did not appear after ${timeoutMs} ms.` };
			},
		},
	});
	const results = () => (f.chat.view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
	/** The call parked: nothing runs, and the browser's alarm is set for its next look. */
	const parked = (what: string) => until(() => alarm?.active === false && alarm.at === clock + 60_000 || undefined, what);
	try {
		await f.start("page_wait", { text: "Ready", timeoutMs: 7_200_000 }, 7);
		await parked("the wait to park after watching ten minutes");
		assert.equal(looks.length, 20);
		assert.equal(results().length, 0);

		clock += 60_000;
		await f.restart();
		await parked("one look after the wake, then another park");
		assert.deepEqual(looks.slice(20), [0]);

		ready = true;
		clock += 60_000;
		await f.restart();
		const waited = await until(() => results().at(-1)?.model?.[0] as unknown as ToolResult | undefined, "the wait's result");
		assert.equal(waited.isError, false);
		assert.match(textOf(waited), /"Ready\\" is there/);
	} finally {
		await f.close();
	}
});

test("with native input, an action goes through the browser's input where the page readied it, never also through page events", async () => {
	const log: string[] = [];
	let aimed: Aimed | undefined = { x: 10, y: 20, detail: 'Clicked button "Buy now".' };
	let scrolled: string | undefined;
	const f = await fixture([tab(7, "example.com")], {
		browser: {
			watch: async () => ({}),
			input: async ({ steps }) => {
				log.push(`input ${JSON.stringify(steps)}`);
				return {};
			},
		},
		page: {
			act: async ({ action, native }) => {
				log.push(`act ${action}${native ? " natively" : ""}`);
				if (native && aimed) return { aimed };
				log.push("page events");
				return { done: { ok: true } };
			},
			field: async () => {
				log.push("field");
				return { value: "Ada L.", note: "The field now holds \"Ada L.\": the page may have reformatted or rejected it." };
			},
			settled: async () => ({ url: "https://example.com/", title: "Example", opened: [], appeared: [], appearedMore: false, ...(scrolled ? { scrolled } : {}) }),
		},
	});
	try {
		const click = await f.call("page_click", { ref: "e1", count: 2 }, 7);
		assert.equal(click.isError, false);
		assert.match(textOf(click), /Clicked button "Buy now"\./);
		const at = { x: 10, y: 20 };
		const steps: InputStep[] = [
			{ kind: "move", ...at }, { kind: "down", ...at, button: "left", clickCount: 1 }, { kind: "up", ...at, button: "left", clickCount: 1 },
			{ kind: "down", ...at, button: "left", clickCount: 2 }, { kind: "up", ...at, button: "left", clickCount: 2 },
		];
		assert.deepEqual(log, ["act click natively", `input ${JSON.stringify(steps)}`]);

		// Typing reads back what the field kept before its Enter, as page events do.
		log.length = 0;
		aimed = { detail: 'Typed into textbox "Name".' };
		const typed = await f.call("page_type", { ref: "e2", text: "Ada", submit: true }, 7);
		assert.deepEqual(log, ["act type natively", 'input [{"kind":"text","text":"Ada"}]', "field", 'input [{"kind":"key","key":"Enter"}]']);
		assert.match(textOf(typed), /Typed into textbox "Name"\. The field now holds "Ada L\."/);

		// Without a ref, into another site's frame: a select-all key stands in for the page's selection, and nothing reads it back.
		log.length = 0;
		aimed = { frame: true, detail: "Typed into the focused field of a frame from another site." };
		await f.call("page_type", { text: "4242" }, 7);
		assert.deepEqual(log, ["act type natively", 'input [{"kind":"key","key":"a","commands":["selectAll"]},{"kind":"text","text":"4242"}]']);

		// A scroll turns the wheel where the page pointed; the page says where it came to rest once the receipt reads it.
		log.length = 0;
		aimed = { x: 640, y: 360, wheel: 300 };
		scrolled = "Scrolled the page down 300 px, to the bottom.";
		const wheel = await f.call("page_scroll", { pixels: 300 }, 7);
		const point = { x: 640, y: 360 };
		assert.deepEqual(log, ["act scroll natively", `input ${JSON.stringify([{ kind: "move", ...point }, { kind: "wheel", ...point, deltaY: 300 }])}`]);
		assert.match(textOf(wheel), /Scrolled the page down 300 px, to the bottom\./);
		scrolled = undefined;

		// A native widget or a covered target: page events act, and native input sends nothing.
		log.length = 0;
		aimed = undefined;
		await f.call("page_click", { ref: "e1" }, 7);
		assert.deepEqual(log, ["act click natively", "page events"]);

		// Switched off, native input is not offered.
		log.length = 0;
		aimed = { x: 10, y: 20 };
		await f.workspace.setPreference({ key: "nativeInput", enabled: false }, context);
		await f.call("page_click", { ref: "e1" }, 7);
		assert.deepEqual(log, ["act click", "page events"]);
	} finally {
		await f.close();
	}
});

test("a dialog an action opens is reported without waiting on the frozen page, and page_dialog answers it", async () => {
	const confirm: Dialog = { type: "confirm", message: "Delete it?" };
	let open: Dialog | null = null;
	const answers: { accept: boolean }[] = [];
	let settledCalls = 0;
	const f = await fixture([tab(7, "example.com")], {
		browser: {
			watch: async () => ({}),
			input: async () => {
				open = confirm;
				return { dialog: confirm };
			},
			dialog: async ({ waitMs }) => {
				if (!open && waitMs) {
					// The page opens it a moment into a page-event action, which then never answers.
					await new Promise((resolve) => setTimeout(resolve, 50));
					open = confirm;
				}
				return open;
			},
			answerDialog: async ({ accept }) => {
				answers.push({ accept });
				open = null;
				return null;
			},
		},
		page: {
			// The select's change handler calls confirm(): its page-event action never answers.
			act: async ({ action }, ctx) => action === "select"
				? new Promise((_resolve, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(ctx.abortSignal?.reason)))
				: { aimed: { x: 1, y: 1, detail: 'Clicked button "Delete".' } },
			settled: async () => {
				settledCalls++;
				return { url: "https://example.com/", title: "Example", opened: [], appeared: [], appearedMore: false };
			},
		},
	});
	try {
		const click = await f.call("page_click", { ref: "e1" }, 7);
		assert.equal(click.isError, false);
		assert.match(textOf(click), /waits on a confirm dialog: “Delete it\?”.*page_dialog/);
		assert.equal(settledCalls, 0, "a frozen page is not asked what changed");

		const answer = await f.call("page_dialog", { accept: false }, 7);
		assert.equal(answer.isError, false);
		assert.match(textOf(answer), /Dismissed confirm “Delete it\?”/);
		assert.deepEqual(answers, [{ accept: false }]);

		const select = await f.call("page_select", { ref: "e3", option: "All" }, 7);
		assert.equal(select.isError, false);
		assert.match(textOf(select), /waits on a confirm dialog/);
	} finally {
		await f.close();
	}
});

test("page_screenshot with saveTo keeps the captured pixels as a chat file, also for a model that cannot see images", async () => {
	const scope = globalThis as Record<string, unknown>;
	const saved = { createImageBitmap: scope.createImageBitmap, OffscreenCanvas: scope.OffscreenCanvas };
	scope.createImageBitmap = async () => ({ width: 2560, height: 1600, close() {} });
	scope.OffscreenCanvas = class {
		width: number;
		height: number;
		constructor(width: number, height: number) {
			this.width = width;
			this.height = height;
		}
		getContext() { return { drawImage() {} }; }
		async convertToBlob({ type }: { type: string }) { return new Blob([new Uint8Array([1, 2, 3])], { type }); }
	};
	const files = await openFiles();
	const captures: unknown[] = [];
	const f = await fixture([tab(7, "example.com")], {
		files,
		vision: false,
		browser: { capture: async (args) => { captures.push(args); return { dataUrl: "data:image/jpeg;base64,AAAA" }; } },
		page: { viewport: async () => ({ width: 1280, height: 800, dpr: 2 }) },
	});
	try {
		const result = await f.call("page_screenshot", { region: [0, 0, 640, 400], saveTo: "shots/top.png" }, 7);
		assert.equal(result.isError, false);
		assert.match(textOf(result), /saved to \/workspace\/shots\/top\.png \(1280×800 px\)/);
		assert.deepEqual(captures, [{ tabId: 7, native: true }]);
		assert.deepEqual([...getOrThrow(await new ChatFiles(files, f.chatId).readBinaryFile("shots/top.png", context))], [1, 2, 3]);
		const shown = await f.call("page_screenshot", {}, 7);
		assert.equal(shown.isError, true);
		assert.match(textOf(shown), /cannot see images: pass saveTo/);
	} finally {
		Object.assign(scope, saved);
		await f.close();
	}
});
