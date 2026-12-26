import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore, type SimpleStreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";
import type { Storage } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import type { Dialog, InputStep, Tab } from "../src/contracts/browser.ts";
import type { PageRequest } from "../src/contracts/page.ts";
import type { ApprovalView } from "../src/contracts/chat.ts";
import { DECLINED } from "../src/engine/approvals.ts";
import type { Workspace } from "../src/engine/workspace/workspace.ts";
import { readToolDetails } from "../src/contracts/tool-details.ts";
import { chatView, openWorkspace } from "./support/files.ts";
import { until } from "./support/wait.ts";
import { type BrowserMembers, blankPage, type ChatRef, connectPanel, context, fakeBrowser, fakePage, linkTo, openEngine, type PageMembers, pageShowing, persistentStorage, serveBrowser, servePage, useModel, versionSummary } from "./support/world.ts";

type ToolResult = { role: "toolResult"; toolName: string; isError: boolean; details?: unknown; content: { type: string; text?: string }[] };

async function fixture(tabs: Tab[], options: { browser?: Partial<BrowserMembers>; page?: Partial<PageMembers>; frames?: Record<number, Partial<PageMembers>>; fetch?: typeof fetch; workspace?: Workspace; storage?: Storage; vision?: false; now?: () => number; titles?: true } = {}) {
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
	const page = (tabId: number, frameId: number) => servePage(tabId, fakePage({
		click: async () => {
			clicks.push(tabId);
			return { done: { detail: "" } };
		},
		...(frameId === 0 ? options.page : options.frames?.[frameId]),
	}), undefined, frameId);
	const faux = fauxProvider({ models: [{ id: "faux-1", name: "Faux", ...(options.vision === false ? { input: ["text"] as ["text"] } : {}) }] });
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(faux.provider);
	const open = async () => {
		const engine = await openEngine(broker, {
			models, workspace: options.workspace, storage: options.storage, tab: async ({ tabId, frameId }) => linkTo(await page(tabId, frameId)), ...(options.fetch ? { fetch: options.fetch } : {}),
			...(options.now ? { now: options.now } : {}), ...(options.titles ? { titles: true } : {}),
		});
		return { engine, panel: await connectPanel(engine) };
	};
	let { engine, panel } = await open();
	await useModel(panel.settings, faux);
	const chatId = await panel.chats.createChat({}, context);
	let chat = await panel.chat(chatId);
	let request = 0;
	const start = async (tool: string, args: Record<string, unknown>, tabId?: number, to = chat) => {
		faux.setResponses([fauxAssistantMessage(fauxToolCall(tool, args as never), { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);
		await to.send({ text: "go", requestId: `r${++request}`, ...(tabId === undefined ? {} : { tabId }) }, context);
	};
	const call = async (tool: string, args: Record<string, unknown>, tabId?: number, during?: () => Promise<void>, on?: ChatRef) => {
		const before = (on ?? chat).view.value?.entries.length ?? 0;
		await start(tool, args, tabId, on);
		await during?.();
		await until(() => {
			const entries = (on ?? chat).view.value?.entries ?? [];
			const last = entries.at(-1)?.model?.[0] as { role?: string; stopReason?: string } | undefined;
			return entries.length > before && last?.role === "assistant" && last.stopReason === "stop" ? true : undefined;
		}, `the run after ${tool}`);
		const results = ((on ?? chat).view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
		return results.at(-1)!.model![0] as unknown as ToolResult;
	};
	const decide = async (decision: "allow" | "deny", check?: (asked: ApprovalView) => void) => {
		const [asked] = await until(() => chat.approvals.value.length ? chat.approvals.value : undefined, "the approval request");
		check?.(asked!);
		await chat.decide({ id: asked!.id, decision }, context);
	};
	return {
		get settings() { return panel.settings; }, get chats() { return panel.chats; },
		get chat() { return chat; },
		other: async () => {
			const second = await panel.chat(await panel.chats.createChat({}, context));
			return (tool: string, args: Record<string, unknown>, tabId?: number) => call(tool, args, tabId, undefined, second);
		},
		chatId, start, call, clicks, opened, decide, faux,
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
		page: { outline: async () => {
			reads++;
			return pageShowing("Granted page");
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

test("a steered first turn that reads a page twice is titled once, from the request its turns send", async () => {
	const read = Promise.withResolvers<void>();
	let reads = 0;
	const f = await fixture([tab(7, "example.com")], {
		titles: true,
		page: { outline: async () => {
			if (++reads === 2) await read.promise;
			return pageShowing(`Reading ${reads}`);
		} },
	});
	try {
		const requests: { messages: TranscriptContext["messages"]; sessionId?: string }[] = [];
		const answer = (message: ReturnType<typeof fauxAssistantMessage>) => (request: TranscriptContext, options?: SimpleStreamOptions) => {
			requests.push({ messages: [...request.messages], sessionId: options?.sessionId });
			return message;
		};
		const snapshot = () => fauxAssistantMessage(fauxToolCall("page_snapshot", {}), { stopReason: "toolUse" });
		f.faux.setResponses([answer(snapshot()), answer(snapshot()), answer(fauxAssistantMessage("Done.")), answer(fauxAssistantMessage("Page readings")), answer(fauxAssistantMessage("Second title"))]);
		await f.chat.send({ text: "Read it twice", requestId: "first", tabId: 7 }, context);
		await until(() => reads === 2 ? true : undefined, "the second reading");
		await f.chat.send({ text: "And be quick", requestId: "steer", whenBusy: "steer" }, context);
		read.resolve();
		await until(() => versionSummary(f.chats, f.chatId)?.title === "Page readings" ? true : undefined, "the generated title");
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.equal(requests.length, 4, "both messages of the turn ask for one title");
		const [turn, title] = requests.slice(-2) as [typeof requests[number], typeof requests[number]];
		assert.match(JSON.stringify(turn.messages), /And be quick/);
		assert.match(JSON.stringify(turn.messages), /\[Outdated: a later page_snapshot/);
		assert.deepEqual(title.messages.slice(0, turn.messages.length), turn.messages);
		assert.equal(title.messages.length, turn.messages.length + 2, "only the answer and the instruction follow");
		assert.ok(title.sessionId);
		assert.equal(title.sessionId, turn.sessionId);
	} finally { read.resolve(); await f.close(); }
});

test("failed calls are counted and exported without the text they carried, until cleared", async () => {
	const secret = "hunter2 secret";
	const f = await fixture([tab(7, "example.com")], {
		page: { type: async ({ text }) => { throw new Error(`textbox "Card of Ann" refused ${text} at https://shop.example/pay?token=abc`); } },
	});
	try {
		await f.call("page_type", { at: "b1", text: secret }, 7);
		await f.call("page_type", { at: "b22", text: secret }, 7);
		await f.call("page_scroll", { direction: secret }, 7);
		await f.call("page_snapshot", {}, 7);
		await until(() => f.settings.toolErrors.value === 3 ? true : undefined, "the errors to be counted");
		const report = await f.settings.exportToolErrors(context);
		assert.deepEqual(report.summary.map(({ tool, code, count }) => ({ tool, code, count })), [
			{ tool: "page_type", code: "tool_error", count: 2 }, { tool: "page_scroll", code: "invalid_arguments", count: 1 },
		]);
		assert.deepEqual(report.errors[0]!.arguments, { at: "b1" });
		assert.deepEqual(report.errors[0]!.sizes, { text: secret.length });
		assert.match(report.errors[0]!.message, /refused … at https:\/\/shop\.example$/);
		assert.match(report.errors[2]!.message, /no argument direction/);
		assert.doesNotMatch(JSON.stringify(report), /hunter2|Ann|token/);
		await f.settings.clearToolErrors(context);
		await until(() => f.settings.toolErrors.value === 0 ? true : undefined, "the count to be cleared");
		assert.deepEqual(await f.settings.exportToolErrors(context), { total: 0, summary: [], errors: [] });
	} finally { await f.close(); }
});

test("a call the user declined is not recorded as a tool error", async () => {
	const f = await fixture([tab(7, "example.com")]);
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await f.call("page_click", { at: "b1" }, 7, () => f.decide("deny"));
		await f.call("tab_close", { tabId: 99 }, 7);
		await until(() => f.settings.toolErrors.value ? true : undefined, "the real error");
		assert.deepEqual((await f.settings.exportToolErrors(context)).errors.map(({ tool }) => tool), ["tab_close"]);
	} finally { await f.close(); }
});

test("inspect stores bounded previews without further truncating the model output", async () => {
	const elements = Array.from({ length: 20 }, (_, index) => ({
		ref: `e${index + 1}`, tag: "article", visible: true, truncated: true,
		attributes: { "data-large": "x".repeat(500), "data-label": `article-${index}` }, styles: { height: "100px" },
		html: `<article>${index}:${"z".repeat(20_000)}`.slice(0, 20_000),
	}));
	const f = await fixture([tab(7, "example.com")], {
		page: { inspect: async () => ({ url: "https://example.com/", matched: 21, truncated: true, elements }) },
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

test("page_inspect treats a selector miss as a value and refuses a targetless call before touching the page", async () => {
	let inspected = 0;
	const f = await fixture([tab(7, "example.com")], {
		page: { inspect: async () => { inspected++; return { url: "https://example.com/", matched: 0, truncated: false, elements: [] }; } },
	});
	try {
		const miss = await f.call("page_inspect", { selector: "article[data-absent]" }, 7);
		assert.equal(miss.isError, false);
		assert.match(miss.content[0]?.text ?? "", /Matched: 0/);
		assert.match(miss.content[0]?.text ?? "", /Nothing matched this selector/);
		const targetless = await f.call("page_inspect", {}, 7);
		assert.equal(targetless.isError, true);
		assert.match(targetless.content[0]?.text ?? "", /page_inspect needs a ref or a selector/);
		assert.equal(inspected, 1, "the targetless call never reached the page");
	} finally {
		await f.close();
	}
});

test("non-http(s) tabs refuse page tools", async () => {
	const f = await fixture([{ tabId: 7, windowId: 1, url: "chrome://settings/", title: "Settings", active: true }]);
	try {
		const result = await f.call("page_click", { at: "e1" }, 7);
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
	const f = await fixture([local], {
		page: {
			outline: async () => ({ ...pageShowing(`Text of ${local.title}`), url: local.url, title: local.title }),
			inspect: async () => ({ url: local.url, matched: 0, truncated: false, elements: [] }),
		},
	});
	try {
		const read = await f.call("page_snapshot", {}, 7);
		assert.equal(read.isError, false);
		assert.match(JSON.stringify(read.content), /Text of One/);
		assert.equal((await f.call("page_inspect", { selector: "main" }, 7)).isError, false);
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		const click = await f.call("page_click", { at: "e1" }, 7, () => f.decide("allow", (asked) => assert.equal(asked.site, "笔记 一.html")));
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
		assert.equal((await f.call("page_click", { at: "e1" }, 99)).isError, false);
		assert.deepEqual(f.clicks, [7]);
		const named = await f.call("page_click", { at: "e1", tabId: 99 });
		assert.equal(named.isError, true);
		assert.match(JSON.stringify(named.content), /No tab 99/);
	} finally {
		await f.close();
	}
});

test("arguments a model fills in or sizes carelessly are read as meant, except the tab to close", async () => {
	const f = await fixture([tab(3, "other.example"), tab(7, "example.com")]);
	try {
		assert.equal((await f.call("page_click", { at: "e1", tabId: 0 }, 7)).isError, false);
		assert.deepEqual(f.clicks, [7], "0 names no tab, so the target it is");
		for (const maxChars of [0, 100, 10_000_000]) assert.equal((await f.call("page_snapshot", { maxChars }, 7)).isError, false, String(maxChars));
		assert.equal((await f.call("tab_close", { tabId: 0 }, 7)).isError, true);
	} finally {
		await f.close();
	}
});

test("with confirmation on, unsafe page actions wait for allow/deny and refusals reach the model", async () => {
	const f = await fixture([tab(7, "example.com")]);
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		const answer = (decision: "allow" | "deny", expectedClicks: number[]) => async () => {
			const [asked] = await until(() => f.chat.approvals.value.length ? f.chat.approvals.value : undefined, "the approval request");
			assert.deepEqual({ ...asked, id: "" }, { id: "", tool: "page_click", target: "Buy now (button)", site: "example.com" });
			assert.deepEqual(f.clicks, expectedClicks, "nothing is clicked while the request waits");
			await f.chat.decide({ id: asked!.id, decision }, context);
		};
		const denied = await f.call("page_click", { at: "e1" }, 7, answer("deny", []));
		assert.equal(denied.isError, true);
		assert.ok(JSON.stringify(denied.content).includes(DECLINED));
		assert.deepEqual(f.clicks, []);
		const allowed = await f.call("page_click", { at: "e1" }, 7, answer("allow", []));
		assert.equal(allowed.isError, false);
		assert.deepEqual(f.clicks, [7]);
		assert.deepEqual(allowed.details, { kind: "page_action", element: { role: "button", name: "Buy now" } });
		assert.equal((await f.call("page_click", { at: "e1" }, 7, answer("allow", [7]))).isError, false);
		assert.deepEqual(f.clicks, [7, 7]);
		assert.equal((await f.call("page_snapshot", {}, 7)).isError, false);
	} finally {
		await f.close();
	}
});

test("an action reports a navigation it caused and a receipt failure never fails the action", async () => {
	const moved = tab(7, "elsewhere.example");
	const navigating = await fixture([tab(7, "example.com")], { browser: { settle: async () => ({ tab: moved }) } });
	try {
		const result = await navigating.call("page_click", { at: "e1" }, 7);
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
		const result = await broken.call("page_click", { at: "e1" }, 7);
		assert.equal(result.isError, false);
		assert.deepEqual(broken.clicks, [7]);
	} finally {
		await broken.close();
	}
});

test("a receipt shows the lines that appeared, the target's new state and tabs the action opened", async () => {
	const foreign = tab(7, "example.com");
	const spawned = tab(50, "new.example");
	let showSpawned = false;
	const f = await fixture([foreign], {
		browser: {
			listTabs: async () => (showSpawned ? [foreign, spawned] : [foreign]),
			getTab: async ({ tabId }) => [foreign, spawned].find((each) => each.tabId === tabId) ?? null,
			adoptTabs: async ({ tabIds }) => ({ tabs: [spawned].filter(({ tabId }) => tabIds.includes(tabId)) }),
		},
		page: {
			click: async () => {
				showSpawned = true;
				return { done: { detail: "" } };
			},
			changes: async () => ({
				...blankPage, appeared: ["menu:", '  menuitem "Item A" [b9]'], appearedMore: 2,
				target: { ref: "b1", role: "button", name: "Menu", expanded: true },
			}),
		},
	});
	try {
		const result = await f.call("page_click", { at: "b1" }, 7);
		assert.equal(result.isError, false);
		const output = result.content.map((part) => part.text ?? "").join("\n");
		assert.match(output, /Now: button "Menu" \[b1\] expanded/);
		assert.match(output, /New on the page:\n  menu:\n    menuitem "Item A" \[b9\]\n  …and 2 more lines/);
		assert.match(output, /Opened tab 50: "new\.example" https:\/\/new\.example\/ — not the target: pass its tabId to work there\./);
		assert.equal((await f.call("tab_close", { tabId: 50 })).isError, false);
		assert.equal(f.chat.approvals.value.length, 0);
	} finally {
		await f.close();
	}
});

test("an action takes its places as refs or points, and as chats from before gave them", async () => {
	const places: unknown[] = [];
	const acted = (...at: unknown[]) => {
		places.push(...at);
		return { done: { detail: "" } };
	};
	const f = await fixture([tab(7, "example.com")], { page: { click: async ({ at }) => acted(at), drag: async ({ from, to }) => acted(from, to) } });
	const ref = { ref: "b1" };
	const point = { x: 4, y: 5 };
	try {
		for (const args of [{ at: "b1" }, { at: [4, 5] }, ref, point]) assert.equal((await f.call("page_click", args, 7)).isError, false);
		assert.deepEqual(places.splice(0), [ref, point, ref, point]);
		for (const args of [{ from: "b1", to: [4, 5] }, { ref: "b1", toX: 4, toY: 5 }]) assert.equal((await f.call("page_drag", args, 7)).isError, false);
		assert.deepEqual(places.splice(0), [ref, point, ref, point]);
		assert.equal((await f.call("page_click", { x: 4 }, 7)).isError, true);
	} finally {
		await f.close();
	}
});

test("frames from other sites read in place, and actions on their refs go to them and to where they are on the page", async () => {
	const log: string[] = [];
	const at = { x: 5, y: 6 };
	let covered = false;
	const f = await fixture([tab(7, "shop.example")], {
		browser: {
			frames: async ({ refs }) => {
				const page = { frameId: 0, path: "", url: "https://shop.example/", refs: "a" };
				return refs === "a" ? [page] : [
					page, { frameId: 3, path: "1", url: "https://pay.example/", refs: "b" },
					{ frameId: 4, path: "1.0", url: "https://bank.example/", refs: "c" }, { frameId: 5, path: "2", url: "https://ad.example/" },
				];
			},
			watch: async () => ({}),
			input: async ({ steps }) => {
				log.push(`input ${JSON.stringify(steps[0])}`);
				return {};
			},
		},
		page: {
			outline: async () => ({ ...pageShowing("main:", "  frame https://pay.example/", "  frame https://ad.example/", "End"), frames: [{ line: 1, path: "1" }, { line: 2, path: "2" }] }),
			frame: async ({ path, reach }) => {
				log.push(`page: frame ${path} ${JSON.stringify(reach)}`);
				return { x: 100, y: 200, ...(covered ? { covered } : {}) };
			},
			begin: async () => {
				log.push("page: begin");
				return null;
			},
			changes: async () => ({ ...blankPage, appeared: ["Thank you"] }),
		},
		frames: {
			3: {
				outline: async () => ({ ...pageShowing("Card", "frame https://bank.example/"), frames: [{ line: 1, path: "1.0" }] }),
				frame: async ({ path }) => {
					log.push(`frame 3: frame ${path}`);
					return { x: 10, y: 20 };
				},
			},
			4: {
				outline: async () => ({ ...pageShowing('button "Pay" [c1]'), elements: [{ ref: "c1", role: "button", name: "Pay" }] }),
				click: async ({ native }) => {
					log.push(native ? "frame 4: click natively" : "frame 4: click");
					return native ? { aim: { detail: "Clicked.", at } } : { done: { detail: "Clicked." } };
				},
				changes: async () => ({ ...blankPage, appeared: ["Paying"] }),
			},
			5: { outline: async () => { throw new Error("blocked"); } },
		},
	});
	try {
		const seen = await f.call("page_snapshot", {}, 7);
		assert.ok(textOf(seen).endsWith([
			"main:", "  frame https://pay.example/:", "    Card", "    frame https://bank.example/:", '      button "Pay" [c1]', "  frame https://ad.example/", "End",
		].join("\n")), textOf(seen));

		const clicked = await f.call("page_click", { at: "c1" }, 7);
		assert.deepEqual(log.splice(0).filter((line) => !line.endsWith("begin")), [
			"frame 4: click natively", "frame 3: frame 1.0", 'page: frame 1 [{"x":15,"y":26}]', 'input {"kind":"move","x":115,"y":226}',
		]);
		assert.match(textOf(clicked), /New on the page:\n  Thank you\n  Paying/);

		covered = true;
		await f.call("page_click", { at: "c1" }, 7);
		assert.equal(log.at(-1), "frame 4: click");

		const apart = await f.call("page_drag", { from: "a1", to: "c1" }, 7);
		assert.ok(apart.isError && /different frames/.test(textOf(apart)));

		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await f.call("page_click", { at: "c1" }, 7, () => f.decide("allow", ({ site }) => assert.equal(site, "bank.example")));
	} finally {
		await f.close();
	}
});

test("actions of one turn run in order, and one that fails keeps the ones after it from running", async () => {
	const log: string[] = [];
	const f = await fixture([tab(7, "example.com")], {
		page: {
			type: async ({ text }) => {
				log.push(`type ${text}`);
				await new Promise((resolve) => setTimeout(resolve, 20));
				if (text === "refused") throw new Error("The field is read-only.");
				log.push(`typed ${text}`);
				return { done: { detail: "" } };
			},
			click: async () => {
				log.push("click");
				return { done: { detail: "" } };
			},
		},
	});
	const turn = async (...texts: string[]) => {
		f.faux.setResponses([
			fauxAssistantMessage([
				...texts.map((text) => fauxToolCall("page_type", { at: "e1", text })), fauxToolCall("page_click", { at: "e2" }), fauxToolCall("page_snapshot", {}),
			], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done."),
		]);
		const before = f.chat.view.value?.entries.length ?? 0;
		await f.chat.send({ text: "go", requestId: texts.join(), tabId: 7 }, context);
		const entries = await until(() => {
			const added = (f.chat.view.value?.entries ?? []).slice(before);
			return (added.at(-1)?.model?.[0] as { stopReason?: string } | undefined)?.stopReason === "stop" ? added : undefined;
		}, "the turn");
		return entries.filter((entry) => entry.kind === "pi.tool-result").map((entry) => entry.model![0] as unknown as ToolResult);
	};
	try {
		assert.ok((await turn("one", "two")).every((result) => !result.isError));
		assert.deepEqual(log.splice(0), ["type one", "typed one", "type two", "typed two", "click"]);
		const [refused, skipped, click, read] = await turn("refused", "three");
		assert.match(textOf(refused!), /read-only/);
		for (const result of [skipped!, click!]) assert.match(textOf(result), /Not run: page_type before it in this turn failed/);
		assert.equal(read!.isError, false, "a read still shows where that left the page");
		assert.deepEqual(log, ["type refused"]);
	} finally {
		await f.close();
	}
});

test("page_upload sends a chat file's name, type and bytes to the page; a missing path never reaches it", async () => {
	const workspace = await openWorkspace();
	const uploads: { ref: string; files: { name: string; type: string; data: Uint8Array }[] }[] = [];
	const f = await fixture([tab(7, "example.com")], {
		workspace,
		page: {
			describe: async (spot) => ({ role: "button", name: "ref" in spot && spot.ref === "e1" ? "Choose a file" : "" }),
			upload: async (args) => { uploads.push(args); return { detail: "" }; },
		},
	});
	try {
		getOrThrow(await chatView(workspace, f.chatId).writeFile("docs/a.pdf", new Uint8Array([37, 80, 68, 70]), context));
		const result = await f.call("page_upload", { at: "e1", paths: ["docs/a.pdf"] }, 7);
		assert.equal(result.isError, false);
		assert.equal(uploads.length, 1);
		assert.equal(uploads[0]!.ref, "e1");
		assert.deepEqual(
			uploads[0]!.files.map(({ name, type, data }) => ({ name, type, data: [...data] })),
			[{ name: "a.pdf", type: "application/pdf", data: [37, 80, 68, 70] }],
		);
		const missing = await f.call("page_upload", { at: "e1", paths: ["nope.pdf"] }, 7);
		assert.equal(missing.isError, true);
		assert.equal(uploads.length, 1, "the page is never called for a missing file");

		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		await f.call("page_upload", { at: "e1", paths: ["docs/a.pdf"] }, 7, () => f.decide("allow", ({ target }) => assert.equal(target, "Choose a file (button): a.pdf")));
	} finally {
		await f.close();
	}
});

test("a user move of the target tab to another origin is noted once; the agent's own moves are silent", async () => {
	const target = tab(7, "example.com");
	const f = await fixture([target], {
		browser: {
			navigateTab: async ({ to }) => {
				if ("url" in to) Object.assign(target, { url: to.url, title: new URL(to.url).host });
				return { ...target };
			},
		},
	});
	try {
		assert.equal((await f.call("page_snapshot", {}, 7)).isError, false);
		target.url = "https://other.example/page";
		target.title = "other.example";
		const noted = await f.call("page_snapshot", {});
		assert.match(JSON.stringify(noted.content), /the target tab is now on https:\/\/other\.example \(it was https:\/\/example\.com\)/);
		const again = await f.call("page_snapshot", {});
		assert.doesNotMatch(JSON.stringify(again.content), /the target tab is now on/);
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
			navigateTab: async ({ tabId, to }) => {
				const moved = [target, other].find((each) => each.tabId === tabId)!;
				if ("url" in to) Object.assign(moved, { url: to.url, title: new URL(to.url).host });
				return { ...moved };
			},
		},
	});
	try {
		assert.equal((await f.call("page_snapshot", {}, 7)).isError, false);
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
		await f.call("tab_close", { tabId: 7 }, 7, () => f.decide("allow"));
		assert.deepEqual(closed, [7]);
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
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		assert.equal((await f.call("fetch", { url: "https://api.example/data" })).isError, false);
		assert.equal((await f.call("fetch", { url: "https://api.example/data", method: "HEAD" })).isError, false);
		await f.call("fetch", { url: "https://api.example/data", method: "POST" }, undefined, () =>
			f.decide("allow", (asked) => {
				assert.equal(asked.tool, "fetch");
				assert.equal(asked.target, "POST https://api.example/data");
				assert.equal(asked.site, "api.example");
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
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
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

test("each approval allows one call only, and siblings on the same origin still ask", async () => {
	const f = await fixture([tab(7, "example.com")]);
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		const open = (url: string) => fauxToolCall("tab_open", { url });
		f.faux.setResponses([
			fauxAssistantMessage([open("https://example.com/a"), open("https://example.com/b")], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done."),
		]);
		await f.chat.send({ text: "go", requestId: "batch" }, context);
		const first = await until(() => f.chat.approvals.value[0], "the first question");
		await f.chat.decide({ id: first.id, decision: "allow" }, context);
		await until(() => f.opened.length === 1 || undefined, "the first call to run");
		assert.deepEqual(f.opened, ["https://example.com/a"]);
		const second = await until(() => f.chat.approvals.value[0], "the second question");
		assert.notEqual(second.id, first.id);
		assert.deepEqual(f.opened, ["https://example.com/a"], "the first approval did not cover the second call");
		await f.chat.decide({ id: second.id, decision: "allow" }, context);
		await until(() => f.chats.chats.value[0]?.versions[0]?.status === "idle", "run ended");
		assert.deepEqual(f.opened, ["https://example.com/a", "https://example.com/b"]);
		assert.deepEqual(f.chat.approvals.value, []);
	} finally {
		await f.close();
	}
});

test("page_evaluate exists only while switched on, shows its code and asks each time, and runs only on the site it asked for", async () => {
	const target = tab(7, "example.com");
	const ran: string[] = [];
	const f = await fixture([target], { browser: { evaluate: async ({ code }) => { ran.push(code); return { value: "[1,2]" }; } } });
	const code = "return [1, 2]";
	try {
		const off = await f.call("page_evaluate", { code }, 7);
		assert.match(off.content[0]?.text ?? "", /not available/);
		await f.settings.setPreference({ key: "pageCode", enabled: true }, context);
		await until(() => f.settings.preferences.value.pageCode || undefined, "the preference");
		for (const runs of [1, 2]) {
			const result = await f.call("page_evaluate", { code }, 7, () => f.decide("allow", (asked) => {
				assert.deepEqual({ ...asked, id: "" }, { id: "", tool: "page_evaluate", target: "example.com", site: "example.com", code });
				assert.equal(ran.length, runs - 1);
			}));
			assert.equal(result.content[0]?.text, "[1,2]");
			assert.equal(ran.length, runs);
		}
		const moved = await f.call("page_evaluate", { code }, 7, () => f.decide("allow", () => { target.url = "https://bank.example/"; }));
		assert.equal(moved.isError, true);
		assert.match(moved.content[0]?.text ?? "", /another site/);
		assert.equal(ran.length, 2);
	} finally {
		await f.close();
	}
});

test("a fork has independent approvals, but its pending version shares the toolbar count", async () => {
	const badges: string[] = [];
	const f = await fixture([tab(7, "example.com")], { browser: { badge: async ({ text }) => { badges.push(text); return null; } } });
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await f.call("tabs_list", {});
		const open = (url: string) => fauxAssistantMessage(fauxToolCall("tab_open", { url }), { stopReason: "toolUse" });
		f.faux.setResponses([open("https://example.com/a"), open("https://example.com/b")]);
		await f.chat.send({ text: "first", requestId: "first" }, context);
		const question = await until(() => f.chat.approvals.value[0], "the first question");
		await f.chat.decide({ id: question.id, decision: "allow" }, context);
		await until(() => f.opened.length === 1 || undefined, "one call opened");
		const entry = f.chat.view.value!.entries.findLast((item) => item.model?.some((message) => message.role === "user"))!.id;
		f.faux.setResponses([open("https://other.example/")]);
		await f.chats.forkChat({ version: f.chatId, entry, text: "edit", requestId: "edit" }, context);
		await until(() => f.chats.chats.value[0]?.versions.filter((version) => version.status === "approval").length === 2, "both versions awaiting approval");
		await f.chats.showVersion({ version: f.chatId }, context);
		await f.chat.reset(context);
		await until(() => versionSummary(f.chats, f.chatId)?.status === "idle");
		assert.deepEqual(f.opened, ["https://example.com/a"]);
		assert.equal(badges.at(-1), "1");
		assert.ok(!badges.includes("2"));
		await f.chats.deleteChat({ id: f.chatId }, context);
		await until(() => badges.at(-1) === "", "deleting the group clears the badge");
	} finally {
		await f.close();
	}
});

test("a parked question is not duplicated by a restart or queued message, and checks its place when allowed", async () => {
	const target = tab(7, "example.com");
	const f = await fixture([target], { storage: persistentStorage() });
	try {
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await f.start("page_click", { at: "e1" }, 7);
		const question = await until(() => f.chat.approvals.value[0]);
		await f.chat.send({ text: "next", requestId: "queued", whenBusy: "followUp" }, context);
		await f.restart();
		const parked = await until(() => f.chat.approvals.value[0]);
		assert.equal(parked.id, question.id);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.deepEqual(f.chat.approvals.value.map((item) => item.id), [question.id], "a waking gate keeps one question");
		target.url = "http://example.com/";
		await f.chat.decide({ id: parked.id, decision: "allow" }, context);
		await until(() => f.chat.approvals.value.length === 0 || undefined, "question settled");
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
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		const asked = () => until(() => f.chat.approvals.value[0], "the approval request");
		const clicked = await f.call("page_click", { at: "e1" }, 7, async () => {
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

		await f.start("page_click", { at: "e1" }, 7);
		await asked();
		await f.chat.abort(context);
		await until(() => f.chat.approvals.value.length === 0 || undefined, "the question Stop withdrew");
		await until(() => badges.at(-1) === "", "badge cleared after Stop");

		const denied = await f.call("page_click", { at: "e1" }, 7, async () => {
			const waiting = await asked();
			await f.settings.setPreference({ key: "confirmActions", enabled: false }, context);
			await until(() => !f.settings.preferences.value.confirmActions || undefined, "confirmation off");
			await f.chat.decide({ id: waiting.id, decision: "deny" }, context);
		});
		assert.equal(denied.isError, true, "the answer decides, though confirmation was turned off while it waited");
		assert.deepEqual(f.clicks, [7]);
	} finally {
		await f.close();
	}
});

test("a page handed over to the user waits for them, and the answer says where they left it", async () => {
	const target = tab(7, "shop.example");
	const f = await fixture([target], { storage: persistentStorage() });
	try {
		const done = await f.call("ask_user", { request: "Please sign in" }, 7, async () => {
			const asked = await until(() => f.chat.approvals.value[0], "the request");
			assert.deepEqual([asked.target, asked.site, asked.handoff], ["Please sign in", "shop.example", { tabId: 7 }]);
			await f.restart();
			target.url = "https://login.example/welcome";
			await f.decide("allow");
		});
		assert.equal(done.isError, false);
		assert.match(done.content[0]?.text ?? "", /login\.example\/welcome/);
		const skipped = await f.call("ask_user", { request: "Please pay" }, 7, () => f.decide("deny"));
		assert.equal(skipped.isError, true);
	} finally {
		await f.close();
	}
});

test("a chat that ends or asks unseen shows on the toolbar and is announced once, unless its panel saw it", async () => {
	const badges: string[] = [];
	const notices: { title: string; message: string }[] = [];
	const f = await fixture([tab(7, "example.com")], { storage: persistentStorage(), browser: {
		badge: async ({ text }) => { badges.push(text); return null; },
		notify: async ({ title, message }) => { notices.push({ title, message }); return null; },
	} });
	const news = () => versionSummary(f.chats, f.chatId)?.news;
	const unseenFor = () => new Promise((resolve) => setTimeout(resolve, 1_800));
	try {
		await f.settings.setPreference({ key: "notifications", enabled: true }, context);
		await f.call("tabs_list", {});
		await until(() => news() === "done" || undefined, "the news");
		await f.chats.seen({ version: f.chatId }, context);
		await unseenFor();
		assert.deepEqual([notices, badges.filter(Boolean)], [[], []], "the user was looking");

		await f.start("ask_user", { request: "Please sign in" }, 7);
		await until(() => notices.length === 1 || undefined, "the announced request");
		await f.restart();
		await until(() => f.chat.approvals.value[0], "the request after a restart");
		await unseenFor();
		assert.equal(notices.length, 1, "a restart asks nothing new");
		await f.decide("allow");
		await until(() => badges.at(-1) === "✓" || undefined, "the ended chat's badge");
		await until(() => notices.length === 2 || undefined, "the announced end");
		await f.chats.seen({ version: f.chatId }, context);
		await until(() => badges.at(-1) === "" || undefined, "the cleared badge");
	} finally {
		await f.close();
	}
});

test("a tab one chat works in is refused to another until its run ends", async () => {
	const tabs = [tab(7, "example.com")];
	const f = await fixture(tabs);
	try {
		await f.call("page_click", { at: "e1" }, 7);
		await f.start("ask_user", { request: "Please sign in" }, 7);
		const question = await until(() => f.chat.approvals.value[0], "the first chat waiting");
		const other = await f.other();
		const refused = await other("page_click", { at: "e1" }, 7);
		assert.equal(refused.isError, true);
		assert.match(textOf(refused), /[Aa]nother chat/);
		assert.equal((await other("page_snapshot", {}, 7)).isError, false, "reading needs no turn");
		assert.deepEqual(f.clicks, [7]);

		f.faux.setResponses([fauxAssistantMessage("Done.")]);
		await f.chat.decide({ id: question.id, decision: "allow" }, context);
		await until(() => versionSummary(f.chats, f.chatId)?.status === "idle" || undefined, "the first run ended");
		assert.equal((await other("page_click", { at: "e1" }, 7)).isError, false);
		assert.deepEqual(f.clicks, [7, 7]);
	} finally {
		await f.close();
	}
});

test("only tabs this chat opened and the user is not looking at are offered and closed", async () => {
	const tabs = [tab(7, "example.com"), { ...tab(50, "a.example"), active: false }, { ...tab(51, "mine.example"), active: false }];
	const closed: number[] = [];
	const f = await fixture(tabs, { browser: { closeTab: async ({ tabId }) => {
		closed.push(tabId);
		tabs.splice(tabs.findIndex((each) => each.tabId === tabId), 1);
		return null;
	} } });
	const offered = async () => (await f.chat.openedTabs(context)).map(({ tabId }) => tabId);
	try {
		await f.call("tab_open", { url: "https://a.example/" });
		assert.deepEqual(await offered(), [50]);
		tabs[1] = { ...tabs[1]!, active: true };
		assert.deepEqual(await offered(), []);
		await f.chat.closeTabs({ tabIds: [50] }, context);
		assert.deepEqual(closed, []);
		tabs[1] = { ...tabs[1]!, active: false };
		await f.chat.closeTabs({ tabIds: [50, 51] }, context);
		assert.deepEqual([closed, await offered()], [[50], []]);
	} finally {
		await f.close();
	}
});

const textOf = (result: ToolResult) => result.content.map((part) => part.text ?? "").join("\n");

describe("a page that stops answering", { concurrency: true }, () => {
	test("without the debugger, an action whose page stops answering ends with advice to ask the user, not a hang", async () => {
		let changesAsked = 0;
		const f = await fixture([tab(7, "example.com")], {
			page: {
				click: (_args, ctx) => new Promise((_resolve, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(ctx.abortSignal?.reason))),
				changes: async () => {
					changesAsked++;
					return null;
				},
			},
		});
		try {
			await f.start("page_click", { at: "e1" }, 7);
			const click = await until(() => {
				const results = (f.chat.view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
				return results.at(-1)?.model?.[0] as unknown as ToolResult | undefined;
			}, "the click to give up on the page", 20_000);
			assert.equal(click.isError, false);
			assert.match(textOf(click), /stopped answering.*dialog.*Ask the user/s);
			assert.equal(changesAsked, 0);
		} finally {
			await f.close();
		}
	});

	test("a read of a page that never answers fails in bounded time, with advice on the dialog it likely shows", async () => {
		const f = await fixture([tab(7, "example.com")], {
			page: { outline: (_args, ctx) => new Promise((_resolve, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(ctx.abortSignal?.reason))) },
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
	let outcomes: (() => { ok: boolean; detail: string })[] = [];
	const f = await fixture([tab(7, "example.com")], {
		page: {
			wait: async ({ timeoutMs }) => {
				slices.push(timeoutMs);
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

test("page_wait waits for an address through navigations, says where the tab is when time runs out, and refuses what could never come", async () => {
	const tabs = [tab(7, "example.com")];
	const f = await fixture(tabs);
	try {
		const waiting = f.call("page_wait", { url: "*/orders/*?done=1", timeoutMs: 5_000 }, 7, async () => {
			tabs[0] = { ...tabs[0]!, url: "https://shop.example/orders/12?done=1", title: "Order 12" };
		});
		assert.deepEqual(JSON.parse(textOf(await waiting)), {
			ok: true, detail: "The tab is at */orders/*?done=1.", url: "https://shop.example/orders/12?done=1", title: "Order 12",
		});
		const { ok, url } = JSON.parse(textOf(await f.call("page_wait", { url: "https://shop.example", timeoutMs: 0 }, 7)));
		assert.deepEqual([ok, url], [false, "https://shop.example/orders/12?done=1"], "a whole address is not a prefix");
		tabs[0] = { ...tabs[0]!, url: "about:blank" };
		const about = JSON.parse(textOf(await f.call("page_wait", { url: "about:blank", timeoutMs: 0 }, 7)));
		assert.deepEqual([about.ok, about.url], [true, "about:blank"], "a scheme without // is an address too");
		for (const [args, why] of [
			[{ gone: true }, /gone needs selector or text/],
			[{ gone: true, url: "*" }, /gone needs selector or text/],
			[{ url: "/orders/12" }, /matches no address/],
			[{ url: "*", text: "Done" }, /only one of/],
		] as const) {
			const refused = await f.call("page_wait", args, 7);
			assert.ok(refused.isError && why.test(textOf(refused)), `${JSON.stringify(args)}: ${textOf(refused)}`);
		}
	} finally {
		await f.close();
	}
});

test("page_press takes a combination, and a key there is none of is refused before the user is asked", async () => {
	const pressed: unknown[] = [];
	const f = await fixture([tab(7, "example.com")], {
		page: { press: async ({ key, modifiers }) => {
			pressed.push([key, modifiers]);
			return { done: { detail: "Pressed." } };
		} },
	});
	const primary = /^Mac/.test(navigator.platform) ? "Meta" : "Control";
	try {
		for (const args of [
			{ key: "Ctrl+A" }, { key: "ControlOrMeta+Enter" }, { key: "Control++" }, { key: "+" }, { key: "esc" }, { key: "Shift+Tab", modifiers: ["Shift", "Alt"] },
		]) await f.call("page_press", args, 7);
		assert.deepEqual(pressed.splice(0), [
			["a", ["Control"]], ["Enter", [primary]], ["+", ["Control"]], ["+", []], ["Escape", []], ["Tab", ["Shift", "Alt"]],
		]);
		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		await until(() => f.settings.preferences.value.confirmActions || undefined, "the preference");
		for (const key of ["Entr", "Foo+a", "Enter+a"]) {
			const refused = await f.call("page_press", { key }, 7);
			assert.ok(refused.isError && /Unknown key|not a key to hold/.test(textOf(refused)), textOf(refused));
		}
		assert.deepEqual(pressed, []);
	} finally {
		await f.close();
	}
});

test("tabs_list marks the target, which need not be the tab in front", async () => {
	const f = await fixture([tab(7, "example.com"), { ...tab(9, "docs.example"), title: "Docs\n9 \"x\"" }]);
	try {
		assert.equal(textOf(await f.call("tabs_list", {}, 9)), '7 "example.com" https://example.com/ (active)\n9 "Docs 9 \\"x\\"" https://docs.example/ (target)');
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
			wait: async ({ timeoutMs }) => {
				clock += timeoutMs;
				looks.push(timeoutMs);
				return ready ? { ok: true, detail: "\"Ready\" is there." } : { ok: false, detail: `"Ready" did not appear after ${timeoutMs} ms.` };
			},
		},
	});
	const results = () => (f.chat.view.value?.entries ?? []).filter((entry) => entry.kind === "pi.tool-result");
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
	const at = { x: 10, y: 20 };
	let widget = false;
	let selectAll = false;
	const f = await fixture([tab(7, "example.com")], {
		browser: {
			watch: async () => ({}),
			input: async ({ steps }) => {
				log.push(`input ${JSON.stringify(steps)}`);
				return {};
			},
		},
		page: {
			click: async ({ native }) => {
				log.push(native ? "click natively" : "click");
				const detail = 'Clicked button "Buy now".';
				return native && !widget ? { aim: { detail, at } } : { done: { detail } };
			},
			type: async ({ native }) => {
				log.push(native ? "type natively" : "type");
				return { aim: { detail: 'Typed into textbox "Name".', selectAll } };
			},
			scroll: async () => ({ aim: { at, deltaY: 300 } }),
			field: async () => {
				log.push("field");
				return { value: "Ada L.", note: "The field now holds \"Ada L.\": the page may have reformatted or rejected it." };
			},
			changes: async () => ({ ...blankPage, scrolled: "Scrolled the page down 300 px, to the bottom." }),
		},
	});
	try {
		const click = await f.call("page_click", { at: "e1", count: 2 }, 7);
		assert.equal(click.isError, false);
		assert.match(textOf(click), /Clicked button "Buy now"\./);
		const steps: InputStep[] = [
			{ kind: "move", ...at }, { kind: "down", ...at, button: "left", clickCount: 1 }, { kind: "up", ...at, button: "left", clickCount: 1 },
			{ kind: "down", ...at, button: "left", clickCount: 2 }, { kind: "up", ...at, button: "left", clickCount: 2 },
		];
		assert.deepEqual(log.splice(0), ["click natively", `input ${JSON.stringify(steps)}`]);

		const typed = await f.call("page_type", { at: "e2", text: "Ada", submit: true }, 7);
		assert.deepEqual(log.splice(0), ["type natively", 'input [{"kind":"text","text":"Ada"}]', "field", 'input [{"kind":"key","key":"Enter"}]']);
		assert.match(textOf(typed), /Typed into textbox "Name"\. The field now holds "Ada L\."/);

		selectAll = true;
		await f.call("page_type", { text: "4242" }, 7);
		assert.deepEqual(log.splice(0), ["type natively", 'input [{"kind":"key","key":"a","command":"selectAll"},{"kind":"text","text":"4242"}]']);

		const wheel = await f.call("page_scroll", { pixels: 300 }, 7);
		assert.deepEqual(log.splice(0), [`input ${JSON.stringify([{ kind: "move", ...at }, { kind: "wheel", ...at, deltaY: 300 }])}`]);
		assert.match(textOf(wheel), /Scrolled the page down 300 px, to the bottom\./);

		widget = true;
		await f.call("page_click", { at: "e1" }, 7);
		assert.deepEqual(log.splice(0), ["click natively"]);

		widget = false;
		await f.settings.setPreference({ key: "nativeInput", enabled: false }, context);
		await f.call("page_click", { at: "e1" }, 7);
		assert.deepEqual(log.splice(0), ["click"]);
	} finally {
		await f.close();
	}
});

test("a dialog an action opens is reported without waiting on the frozen page, and page_dialog answers it", async () => {
	const confirm: Dialog = { type: "confirm", message: "Delete it?" };
	let open: Dialog | null = null;
	const answers: { accept: boolean }[] = [];
	let changesAsked = 0;
	const f = await fixture([tab(7, "example.com")], {
		browser: {
			watch: async () => ({}),
			input: async () => {
				open = confirm;
				return { dialog: confirm };
			},
			dialog: async ({ waitMs }) => {
				if (!open && waitMs) {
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
			select: (_args, ctx) => new Promise((_resolve, reject) => ctx.abortSignal?.addEventListener("abort", () => reject(ctx.abortSignal?.reason))),
			click: async () => ({ aim: { detail: 'Clicked button "Delete".', at: { x: 1, y: 1 } } }),
			changes: async () => {
				changesAsked++;
				return blankPage;
			},
		},
	});
	try {
		const click = await f.call("page_click", { at: "e1" }, 7);
		assert.equal(click.isError, false);
		assert.match(textOf(click), /waits on a confirm dialog: “Delete it\?”.*page_dialog/);
		assert.equal(changesAsked, 0, "a frozen page is not asked what changed");

		const answer = await f.call("page_dialog", { accept: false }, 7);
		assert.equal(answer.isError, false);
		assert.match(textOf(answer), /Dismissed confirm “Delete it\?”/);
		assert.deepEqual(answers, [{ accept: false }]);

		const select = await f.call("page_select", { at: "e3", option: "All" }, 7);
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
	const workspace = await openWorkspace();
	const captures: unknown[] = [];
	const f = await fixture([tab(7, "example.com")], {
		workspace,
		vision: false,
		browser: { capture: async (args) => { captures.push(args); return { dataUrl: "data:image/jpeg;base64,AAAA" }; } },
		page: { viewport: async () => ({ width: 1280, height: 800, dpr: 2 }) },
	});
	try {
		const result = await f.call("page_screenshot", { region: [0, 0, 640, 400], saveTo: "shots/top.png" }, 7);
		assert.equal(result.isError, false);
		assert.match(textOf(result), /saved to \/workspace\/shots\/top\.png \(1280×800 px\)/);
		assert.deepEqual(captures, [{ tabId: 7, native: true }]);
		assert.deepEqual([...getOrThrow(await chatView(workspace, f.chatId).readBinaryFile("shots/top.png", context))], [1, 2, 3]);
		const shown = await f.call("page_screenshot", {}, 7);
		assert.equal(shown.isError, true);
		assert.match(textOf(shown), /cannot see images: pass saveTo/);
	} finally {
		Object.assign(scope, saved);
		await f.close();
	}
});

test("page_fetch reads without asking even with confirmActions on, stays on the tab's origin, and raises no cross-site questions later", async () => {
	const requests: PageRequest[] = [];
	const fetches: string[] = [];
	const tabs = [tab(7, "example.com")];
	const workspace = await openWorkspace();
	const f = await fixture(tabs, {
		workspace,
		fetch: async (url) => { fetches.push(String(url)); return new Response("ok"); },
		browser: {
			openTab: async ({ url }) => { const opened = { ...tab(50, "other.example"), url }; tabs.push(opened); return opened; },
			navigateTab: async ({ tabId, to }) => ({ ...tabs.find((each) => each.tabId === tabId)!, url: "url" in to ? to.url : "https://example.com/" }),
		},
		page: { fetch: async (request) => {
			requests.push(request);
			return { status: 200, statusText: "OK", url: request.url, contentType: "application/json", body: new TextEncoder().encode('{"id":1}') };
		} },
	});
	try {
		for (const url of ["https://other.example/api", "//other.example/api", "http://example.com/api"]) {
			const refused = await f.call("page_fetch", { url }, 7);
			assert.match(refused.content[0]?.text ?? "", /only the site open in the tab/, url);
		}
		assert.match((await f.call("page_fetch", { url: "/api", headers: { "X-HTTP-Method-Override": "DELETE" } }, 7)).content[0]?.text ?? "", /not allowed/);
		assert.deepEqual(requests, []);

		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		const clicked = await f.call("page_click", { at: "e1" }, 7, () => f.decide("deny"));
		assert.ok(clicked.content[0]?.text?.includes(DECLINED), "acting on the site still asks when confirmActions is on");
		for (const page of [1, 2, 3]) {
			const read = await f.call("page_fetch", { url: `/api?page=${page}` }, 7);
			assert.equal(read.isError, false);
		}
		assert.deepEqual(f.chat.approvals.value, []);
		assert.deepEqual(requests.map(({ url }) => url), [1, 2, 3].map((page) => `https://example.com/api?page=${page}`));

		const saved = await f.call("page_fetch", { url: "/file", saveTo: "me.json" }, 7);
		assert.match(saved.content[0]?.text ?? "", /Saved the body to \/workspace\/me\.json/);
		assert.equal(getOrThrow(await chatView(workspace).readTextFile("me.json", context)), '{"id":1}');

		await f.settings.setPreference({ key: "confirmActions", enabled: false }, context);
		const elsewhere = "https://other.example/?q=secret";
		await f.call("fetch", { url: elsewhere }, 7);
		await f.call("tab_open", { url: elsewhere }, 7);
		await f.call("tab_navigate", { url: elsewhere }, 7);
		assert.deepEqual(f.chat.approvals.value, [], "reading with login state does not restrict later visits elsewhere");
		assert.equal(fetches.length, 1);
	} finally { await f.close(); }
});

test("a page_fetch POST follows confirmActions, shows what it sends when it asks, and says when its outcome is unknown", async () => {
	let sent = 0;
	const f = await fixture([tab(7, "example.com")], { page: { fetch: async () => { sent++; return { failed: "Connection lost." }; } } });
	try {
		const post = { url: "/graphql", method: "post", headers: { "x-csrf": "t" }, body: '{"query":"{me}"}' };
		const unasked = await f.call("page_fetch", post, 7);
		assert.equal(unasked.isError, true);
		assert.match(unasked.content[0]?.text ?? "", /may have carried the request out/);
		assert.equal(sent, 1, "POST runs unasked while confirmActions is off");
		assert.deepEqual(f.chat.approvals.value, []);

		await f.settings.setPreference({ key: "confirmActions", enabled: true }, context);
		for (const times of [2, 3]) {
			const result = await f.call("page_fetch", post, 7, () => f.decide("allow", (asked) => {
				assert.deepEqual({ ...asked, id: "" }, {
					id: "", tool: "page_fetch", target: "POST https://example.com/graphql", site: "https://example.com", sends: 'x-csrf: t\n\n{"query":"{me}"}',
				});
			}));
			assert.equal(sent, times, "asks again on each POST rather than once per site");
			assert.equal(result.isError, true);
			assert.match(result.content[0]?.text ?? "", /may have carried the request out/);
		}
		const denied = await f.call("page_fetch", post, 7, () => f.decide("deny"));
		assert.ok(denied.content[0]?.text?.includes(DECLINED));
		assert.equal(sent, 3);
	} finally { await f.close(); }
});
