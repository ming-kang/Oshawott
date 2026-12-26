import assert from "node:assert/strict";
import { test } from "node:test";
import { browserGlobal } from "./support/browser-global.ts";
import { startBroker } from "../src/broker/broker.ts";
import { Browser } from "../src/contracts/browser.ts";
import type { Principal } from "../src/contracts/hosts.ts";
import { BACKGROUND_CONTEXT, createHost, memoryLinkPair, withAbortSignal, type Context } from "../src/lib/chord.ts";

const context = BACKGROUND_CONTEXT;

type ChangeListener = (tabId: number, change: { status?: string }) => void;
interface FakeTab { id: number; windowId: number; status: string; url: string; title: string; active: boolean; openerTabId?: number; muted?: boolean }

const listeners = new Set<ChangeListener>();
const removedListeners = new Set<(tabId: number) => void>();
const tabs = new Map<number, FakeTab>();
const permissionListeners = new Set<() => void>();
let siteGranted = true;
let tabGranted = false;
let checkedOrigins: string[][] = [];
let injectionError: string | undefined;
let injections = 0;
let fileSchemeGranted = true;
let nextTabId = 100;
let newTabStatus = "loading";
const fire = (tabId: number, status: string) => {
	for (const listener of [...listeners]) listener(tabId, { status });
};
const activatedListeners = new Set<(info: { tabId: number; windowId: number }) => void>();
let onPopup: (details: { tabId: number; sourceTabId: number }) => void = () => {};
let onCapture: (windowId: number) => Promise<string> = async () => "data:image/jpeg;base64,";
const storageArea = (stored: Record<string, unknown>) => ({
	get: async (key: string) => ({ [key]: stored[key] }),
	set: async (items: Record<string, unknown>) => { Object.assign(stored, items); },
});

type Debuggee = { tabId?: number };
const debuggerEvents = new Set<(source: Debuggee, method: string, params?: unknown) => void>();
const debuggerDetaches = new Set<(source: Debuggee, reason: string) => void>();
const attached = new Set<number>();
const foreign = new Set<number>();
const commands: { tabId: number; method: string; params?: Record<string, unknown> }[] = [];
let onCommand: (tabId: number, method: string, params?: Record<string, unknown>) => Promise<unknown> = async () => ({});
const emit = (tabId: number, method: string, params: unknown) => {
	for (const listener of [...debuggerEvents]) listener({ tabId }, method, params);
};
type WebRequestStage = "onBeforeRequest" | "onCompleted" | "onErrorOccurred";
const webRequestListeners = new Map<WebRequestStage, Set<(details: object) => void>>();
const webRequestEvent = (stage: WebRequestStage) => ({
	addListener: (listener: (details: object) => void) => {
		if (!webRequestListeners.has(stage)) webRequestListeners.set(stage, new Set());
		webRequestListeners.get(stage)!.add(listener);
	},
	removeListener: (listener: (details: object) => void) => webRequestListeners.get(stage)?.delete(listener),
});
const request = (stage: WebRequestStage, details: object) => {
	for (const listener of [...webRequestListeners.get(stage) ?? []]) listener(details);
};

Object.assign(browserGlobal, {
	permissions: {
		contains: async ({ origins }: { origins: string[] }) => { checkedOrigins.push(origins); return siteGranted; },
		onAdded: {
			addListener: (listener: () => void) => permissionListeners.add(listener),
			removeListener: (listener: () => void) => permissionListeners.delete(listener),
		},
	},
	scripting: { executeScript: async ({ target }: { target: { tabId: number } }) => {
		injections++;
		if (injectionError) throw new Error(injectionError);
		if (tabs.get(target.tabId)?.url.startsWith("file:") && !fileSchemeGranted) {
			throw new Error("Missing host permission for the tab");
		}
		if (!siteGranted && !tabGranted) throw new Error("Missing host permission for the tab");
		return [{}];
	} },
	tabs: {
		create: async ({ url }: { url: string }) => {
			const created = { ...tab(nextTabId++, newTabStatus), url };
			tabs.set(created.id, created);
			return { ...created };
		},
		update: async (tabId: number, change: Partial<FakeTab>) => {
			if (change.active) for (const other of tabs.values()) other.active = false;
			return { ...Object.assign(tabs.get(tabId)!, change) };
		},
		group: async ({ groupId = 1 }: { groupId?: number }) => groupId,
		get: async (tabId: number) => {
			const tab = tabs.get(tabId);
			if (!tab) throw new Error(`No tab ${tabId}`);
			return { ...tab };
		},
		onUpdated: {
			addListener: (listener: ChangeListener) => listeners.add(listener),
			removeListener: (listener: ChangeListener) => listeners.delete(listener),
		},
		onRemoved: {
			addListener: (listener: (tabId: number) => void) => removedListeners.add(listener),
			removeListener: (listener: (tabId: number) => void) => removedListeners.delete(listener),
		},
		onActivated: {
			addListener: (listener: (info: { tabId: number; windowId: number }) => void) => activatedListeners.add(listener),
			removeListener: (listener: (info: { tabId: number; windowId: number }) => void) => activatedListeners.delete(listener),
		},
		captureVisibleTab: (windowId: number) => onCapture(windowId),
	},
	webNavigation: { onCreatedNavigationTarget: { addListener: (listener: typeof onPopup) => { onPopup = listener; } } },
	storage: { session: storageArea({}), local: storageArea({}) },
	webRequest: { onBeforeRequest: webRequestEvent("onBeforeRequest"), onCompleted: webRequestEvent("onCompleted"), onErrorOccurred: webRequestEvent("onErrorOccurred") },
	debugger: {
		attach: async ({ tabId }: Debuggee) => {
			if (attached.has(tabId!) || foreign.has(tabId!)) throw new Error(`Another debugger is already attached to the tab with id: ${tabId}.`);
			attached.add(tabId!);
		},
		detach: async ({ tabId }: Debuggee) => {
			if (!attached.delete(tabId!)) throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`);
		},
		sendCommand: async ({ tabId }: Debuggee, method: string, params?: Record<string, unknown>) => {
			commands.push({ tabId: tabId!, method, ...(params === undefined ? {} : { params }) });
			return onCommand(tabId!, method, params);
		},
		onEvent: {
			addListener: (listener: (source: Debuggee, method: string, params?: unknown) => void) => debuggerEvents.add(listener),
			removeListener: (listener: (source: Debuggee, method: string, params?: unknown) => void) => debuggerEvents.delete(listener),
		},
		onDetach: {
			addListener: (listener: (source: Debuggee, reason: string) => void) => debuggerDetaches.add(listener),
			removeListener: (listener: (source: Debuggee, reason: string) => void) => debuggerDetaches.delete(listener),
		},
	},
});

const tab = (tabId: number, status = "complete"): FakeTab => ({
	id: tabId, windowId: 1, status, url: "https://example.com/", title: "Example", active: true,
});

async function client() {
	const broker = await startBroker(context);
	const host = createHost<Principal>({ onError: () => {} });
	const [engineEnd, brokerEnd] = memoryLinkPair();
	broker.accept(brokerEnd, { principal: { kind: "engine" } }, context);
	host.connect(engineEnd, { principal: { kind: "engine" } }, context);
	await host.load([], context);
	const browser = await host.get(Browser, {}, context);
	return {
		siteAccess: (tabId: number, ctx: Context = context) => browser.siteAccess({ tabId }, ctx),
		attach: (tabId: number) => browser.attach({ tabId, frameId: 0 }, context),
		settle: (tabId: number) => browser.settle({ tabId }, context),
		openTab: (url: string) => browser.openTab({ url }, context),
		capture: (tabId: number, native = false) => browser.capture({ tabId, native }, context),
		browser,
		close: async () => {
			browser.release();
			await host.close(context);
			await broker.close(context);
		},
	};
}

test("site access checks the tab origin once when granted and skips non-http tabs", async () => {
	const { siteAccess, close } = await client();
	try {
		tabs.set(7, { ...tab(7), url: "https://example.com:8443/notes" });
		checkedOrigins = [];
		const before = injections;
		await siteAccess(7);
		assert.deepEqual(checkedOrigins, [["https://example.com/*"]]);
		assert.equal(injections, before);
		tabs.set(8, { ...tab(8), url: "about:blank" });
		await siteAccess(8);
		assert.equal(checkedOrigins.length, 1);
		assert.equal(permissionListeners.size, 0);
		await assert.rejects(siteAccess(999), /No tab 999/);
		assert.equal(permissionListeners.size, 0);
	} finally { await close(); }
});

test("local files are allowed when a probe injection succeeds", async () => {
	const { siteAccess, attach, close } = await client();
	try {
		tabs.set(7, { ...tab(7), url: "file:///tmp/notes.html", title: "Notes" });
		checkedOrigins = [];
		fileSchemeGranted = false;
		const before = injections;
		await assert.rejects(siteAccess(7), /local file access/i);
		await assert.rejects(siteAccess(7), /Firefox 153/);
		assert.equal(injections, before + 2);
		assert.deepEqual(checkedOrigins, []);
		assert.equal(permissionListeners.size, 0);

		fileSchemeGranted = true;
		await siteAccess(7);
		assert.equal(injections, before + 3);
		assert.deepEqual(checkedOrigins, []);
		await attach(7);
	} finally {
		fileSchemeGranted = true;
		await close();
	}
});

test("site access recognizes a temporary tab grant without an origin permission", async () => {
	const { siteAccess, close } = await client();
	try {
		tabs.set(7, tab(7));
		siteGranted = false;
		tabGranted = true;
		injections = 0;
		await siteAccess(7, withAbortSignal(AbortSignal.timeout(1_000), context));
		assert.equal(injections, 1);
		assert.equal(permissionListeners.size, 0);
	} finally { siteGranted = true; tabGranted = false; await close(); }
});

test("site access preserves unrelated probe failures and removes its listener", async () => {
	const { siteAccess, close } = await client();
	try {
		tabs.set(7, tab(7));
		siteGranted = false;
		injectionError = "Tab was closed";
		await assert.rejects(siteAccess(7), /Tab was closed/);
		assert.equal(permissionListeners.size, 0);
	} finally { siteGranted = true; injectionError = undefined; await close(); }
});

test("site access waits for a grant, then continues the same call and removes listeners", async () => {
	const { siteAccess, close } = await client();
	try {
		tabs.set(7, tab(7));
		siteGranted = false;
		let completed = false;
		const pending = siteAccess(7).then(() => { completed = true; });
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.equal(completed, false);
		assert.equal(permissionListeners.size, 1);
		for (const listener of permissionListeners) listener();
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.equal(completed, false);
		siteGranted = true;
		for (const listener of permissionListeners) listener();
		await pending;
		assert.equal(permissionListeners.size, 0);
	} finally { siteGranted = true; await close(); }
});

test("stopping a site access wait rejects and removes its listener", async () => {
	const { siteAccess, close } = await client();
	try {
		tabs.set(7, tab(7));
		siteGranted = false;
		const controller = new AbortController();
		const pending = siteAccess(7, withAbortSignal(controller.signal, context));
		const rejected = assert.rejects(pending);
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.equal(permissionListeners.size, 1);
		controller.abort();
		await rejected;
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.equal(permissionListeners.size, 0);
	} finally { siteGranted = true; await close(); }
});

test("settle returns once the load an action started completes, not at the load timeout", async () => {
	const { browser, settle, close } = await client();
	try {
		tabs.set(7, tab(7));
		const at = performance.now();
		const pending = settle(7);
		setTimeout(() => fire(7, "loading"), 50);
		setTimeout(() => {
			tabs.get(7)!.status = "complete";
			fire(7, "complete");
		}, 200);
		assert.equal((await pending).tab.tabId, 7);
		const elapsed = performance.now() - at;
		assert.ok(elapsed < 5_000, `settle on a navigating tab took ${Math.round(elapsed)}ms`);

		tabs.set(9, tab(9));
		const { cursor } = await browser.watch({ tabId: 9 }, context);
		const sent = browser.settle({ tabId: 9, cursor: cursor! }, context);
		setTimeout(() => request("onBeforeRequest", { requestId: "login", tabId: 9, method: "POST", url: "https://example.com/login" }), 20);
		setTimeout(() => request("onCompleted", { requestId: "login", tabId: 9, statusCode: 200 }), 450);
		setTimeout(() => {
			tabs.get(9)!.status = "loading";
			fire(9, "loading");
		}, 470);
		setTimeout(() => {
			Object.assign(tabs.get(9)!, { status: "complete", url: "https://example.com/home" });
			fire(9, "complete");
		}, 800);
		assert.equal((await sent).tab.url, "https://example.com/home");
	} finally {
		await close();
	}
});

test("attach explains revoked site access without hiding unrelated injection failures", async () => {
	const { attach, close } = await client();
	try {
		for (const message of [
			"Missing host permission for the tab",
			'Cannot access contents of the page. Extension manifest must request permission to access the respective host.',
		]) {
			injectionError = message;
			await assert.rejects(attach(7), /grant site access in the browser prompt or the browser's extension settings, then retry/);
		}
		injectionError = "Cannot access a chrome:// URL";
		await assert.rejects(attach(7), /Cannot access a chrome:\/\/ URL/);
		injectionError = undefined;
		await attach(7);
	} finally {
		injectionError = undefined;
		await close();
	}
});

test("settle returns quickly when an action starts no load, and when one is already in flight", async () => {
	const { settle, close } = await client();
	try {
		tabs.set(7, tab(7));
		const quiet = performance.now();
		assert.equal((await settle(7)).tab.tabId, 7);
		const idle = performance.now() - quiet;
		assert.ok(idle < 2_000, `settle on a quiet tab took ${Math.round(idle)}ms`);

		tabs.set(8, tab(8, "loading"));
		const at = performance.now();
		const pending = settle(8);
		setTimeout(() => {
			tabs.get(8)!.status = "complete";
			fire(8, "complete");
		}, 150);
		assert.equal((await pending).tab.tabId, 8);
		const elapsed = performance.now() - at;
		assert.ok(elapsed < 5_000, `settle on a loading tab took ${Math.round(elapsed)}ms`);
	} finally {
		await close();
	}
});

test("openTab waits for the load it started, and returns at once when that load already finished", async () => {
	const { openTab, close } = await client();
	try {
		const pending = openTab("https://example.com/slow");
		let done = false;
		void pending.then(() => { done = true; });
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(done, false);
		const id = nextTabId - 1;
		tabs.get(id)!.status = "complete";
		fire(id, "complete");
		assert.equal((await pending).tabId, id);

		newTabStatus = "complete";
		const at = performance.now();
		const opened = await openTab("https://example.com/fast");
		assert.equal(opened.url, "https://example.com/fast");
		assert.ok(performance.now() - at < 2_000, "openTab on a finished load waited for the load timeout");
		assert.equal(listeners.size, 0);
		assert.equal(removedListeners.size, 0);
	} finally {
		newTabStatus = "loading";
		await close();
	}
});

test("only the tabs an action opened are adopted, and in the background they are silent and leave the user's tab in front", async () => {
	const { browser, close } = await client();
	try {
		tabs.set(30, { ...tab(30), active: false });
		tabs.set(31, { ...tab(31), active: false });
		tabs.set(32, { ...tab(32), openerTabId: 31 });
		onPopup({ tabId: 32, sourceTabId: 30 });
		tabs.set(33, { ...tab(33), active: false, openerTabId: 31 });
		tabs.set(34, { ...tab(34), active: false, openerTabId: 30, url: "chrome://newtab/" });
		const adopted = await browser.adoptTabs({ opener: 30, tabIds: [32, 33, 34], group: 5, front: 31 }, context);
		assert.deepEqual(adopted.tabs.map(({ tabId }) => tabId), [32]);
		assert.equal(adopted.groupId, 5);
		assert.deepEqual([32, 33, 34].map((id) => tabs.get(id)!.muted), [true, undefined, undefined]);
		assert.equal(tabs.get(31)!.active, true);
	} finally {
		for (const id of [30, 31, 32, 33, 34]) tabs.delete(id);
		await close();
	}
});

test("a screenshot is discarded when the user turns to another tab during the capture, never handed over", async () => {
	const { capture, close } = await client();
	try {
		tabs.set(7, tab(7));
		onCapture = async (windowId) => {
			for (const listener of [...activatedListeners]) listener({ tabId: 9, windowId });
			return "data:image/jpeg;base64,b3RoZXI=";
		};
		await assert.rejects(capture(7), /changed while it was being captured/);
		onCapture = async () => "data:image/jpeg;base64,c2VsZg==";
		assert.deepEqual(await capture(7), { dataUrl: "data:image/jpeg;base64,c2VsZg==" });
		assert.equal(activatedListeners.size, 0);
	} finally {
		onCapture = async () => "data:image/jpeg;base64,";
		await close();
	}
});

test("native input stops at a dialog it opens, page tools refuse the frozen page until the dialog is answered", async () => {
	const { browser, siteAccess, close } = await client();
	const held = Promise.withResolvers<void>();
	try {
		tabs.set(21, tab(21));
		onCommand = async (tabId, method, params) => {
			if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") {
				emit(tabId, "Page.javascriptDialogOpening", { type: "confirm", message: "Delete it?" });
				await held.promise;
			}
			if (method === "Page.handleJavaScriptDialog") {
				emit(tabId, "Page.javascriptDialogClosed", { result: true });
				held.resolve();
			}
			return {};
		};
		assert.equal((await browser.watch({ tabId: 21, native: true }, context)).reason, undefined);
		const at = { x: 10, y: 20 };
		const left = { button: "left", clickCount: 1 } as const;
		const outcome = await browser.input({ tabId: 21, steps: [
			{ kind: "move", ...at }, { kind: "down", ...at, ...left }, { kind: "up", ...at, ...left },
			{ kind: "down", ...at, ...left, clickCount: 2 }, { kind: "up", ...at, ...left, clickCount: 2 },
		] }, context);
		assert.deepEqual(outcome.dialog, { type: "confirm", message: "Delete it?" });
		assert.equal(commands.filter((each) => each.tabId === 21 && each.params?.type === "mousePressed").length, 1);
		await assert.rejects(siteAccess(21), /confirm dialog: “Delete it\?”.*page_dialog/);
		await browser.answerDialog({ tabId: 21, accept: true }, context);
		assert.deepEqual(commands.at(-1), { tabId: 21, method: "Page.handleJavaScriptDialog", params: { accept: true } });
		await siteAccess(21);
		assert.equal(await browser.dialog({ tabId: 21 }, context), null);

		onCommand = async (tabId, method, params) => {
			if (params?.type === "mousePressed") {
				emit(tabId, "Page.javascriptDialogOpening", { type: "confirm", message: "Sure?" });
				await new Promise<void>((resolve) => { onCommand = async () => { resolve(); return {}; }; });
				emit(tabId, "Page.javascriptDialogClosed", { result: true });
			}
			return {};
		};
		assert.equal((await browser.input({ tabId: 21, steps: [{ kind: "down", ...at, ...left }, { kind: "up", ...at, ...left }] }, context)).dialog?.message, "Sure?");
		await browser.answerDialog({ tabId: 21, accept: true }, context);
		const sent = commands.length;
		await browser.input({ tabId: 21, steps: [{ kind: "move", x: 50, y: 60 }] }, context);
		assert.deepEqual(commands.slice(sent).map(({ params }) => [params?.type, params?.x, params?.buttons]), [["mouseReleased", 10, 0], ["mouseMoved", 50, 0]]);
	} finally {
		onCommand = async () => ({});
		await browser.releaseNative({}, context);
		await close();
	}
});

test("settle waits for the requests an action started and reports how they ended, with alerts and downloads", async () => {
	const { browser, close } = await client();
	try {
		tabs.set(22, tab(22));
		const { cursor } = await browser.watch({ tabId: 22, native: true }, context);
		emit(22, "Network.requestWillBeSent", { requestId: "old", type: "Fetch", request: { method: "GET", url: "https://example.com/before" } });
		const at = performance.now();
		const settled = browser.settle({ tabId: 22, cursor: cursor! + 1 }, context);
		setTimeout(() => {
			emit(22, "Network.requestWillBeSent", { requestId: "save", type: "XHR", request: { method: "POST", url: "https://example.com/api/save" } });
			emit(22, "Network.requestWillBeSent", { requestId: "img", type: "Image", request: { method: "GET", url: "https://example.com/a.png" } });
			emit(22, "Page.javascriptDialogOpening", { type: "alert", message: "Saved?" });
			emit(22, "Page.downloadWillBegin", { frameId: "f", guid: "g", url: "https://example.com/report", suggestedFilename: "report.csv" });
		}, 50);
		setTimeout(() => {
			emit(22, "Network.responseReceived", { requestId: "save", response: { status: 500 } });
			emit(22, "Network.loadingFinished", { requestId: "save" });
		}, 250);
		const { requests, alerts, dialog, downloads } = await settled;
		assert.ok(performance.now() - at >= 240, "settle returned before the request ended");
		assert.deepEqual(requests, [{ method: "POST", url: "https://example.com/api/save", status: 500 }]);
		assert.deepEqual(alerts, ["Saved?"]);
		assert.deepEqual(downloads, [{ name: "report.csv", url: "https://example.com/report" }]);
		assert.equal(dialog, undefined);
		assert.ok(commands.some((each) => each.tabId === 22 && each.method === "Page.handleJavaScriptDialog"));

		await browser.releaseNative({}, context);
		const { cursor: watched } = await browser.watch({ tabId: 22 }, context);
		const later = browser.settle({ tabId: 22, cursor: watched! }, context);
		setTimeout(() => {
			request("onBeforeRequest", { requestId: "9", tabId: 22, method: "GET", url: "https://example.com/api/list" });
			request("onBeforeRequest", { requestId: "10", tabId: 99, method: "GET", url: "https://other.example/elsewhere" });
			request("onBeforeRequest", { requestId: "9", tabId: 22, method: "GET", url: "https://example.com/api/list?page=1" });
		}, 50);
		setTimeout(() => request("onErrorOccurred", { requestId: "9", tabId: 22, method: "GET", url: "https://example.com/api/list?page=1", error: "net::ERR_CONNECTION_RESET" }), 150);
		assert.deepEqual((await later).requests, [{ method: "GET", url: "https://example.com/api/list?page=1", error: "ERR_CONNECTION_RESET" }]);
	} finally {
		await browser.releaseNative({}, context);
		await close();
	}
});

test("native key combinations shift letters and punctuation and type no text under a held non-Shift modifier", async () => {
	const { browser, close } = await client();
	try {
		tabs.set(24, tab(24));
		assert.equal((await browser.watch({ tabId: 24, native: true }, context)).reason, undefined);
		const before = commands.length;
		await browser.input({ tabId: 24, steps: [
			{ kind: "key", key: "a", modifiers: ["Alt"] },
			{ kind: "key", key: "/", modifiers: ["Shift"] },
			{ kind: "key", key: "1", modifiers: ["Shift"] },
			{ kind: "key", key: "a", modifiers: ["Control", "Shift"] },
		] }, context);
		const main = commands.slice(before)
			.filter((each) => each.method === "Input.dispatchKeyEvent")
			.map((each) => each.params as { type: string; key: string; code: string; text?: string; modifiers: number })
			.filter((each) => each.type !== "keyUp" && !["Alt", "Control", "Meta", "Shift"].includes(each.key));
		assert.deepEqual(main.map(({ type, key, code, text, modifiers }) => ({ type, key, code, text, modifiers })), [
			{ type: "rawKeyDown", key: "a", code: "KeyA", text: undefined, modifiers: 1 },
			{ type: "keyDown", key: "?", code: "Slash", text: "?", modifiers: 8 },
			{ type: "keyDown", key: "!", code: "Digit1", text: "!", modifiers: 8 },
			{ type: "rawKeyDown", key: "A", code: "KeyA", text: undefined, modifiers: 10 },
		]);
	} finally {
		await browser.releaseNative({}, context);
		tabs.delete(24);
		await close();
	}
});

test("a tab opened in the background draws as if in front, and a screenshot that fails there is retried without that", async () => {
	const { browser, close } = await client();
	let focused = false;
	try {
		newTabStatus = "complete";
		onCommand = async (_tabId, method, params) => {
			if (method === "Emulation.setFocusEmulationEnabled") focused = params?.enabled === true;
			if (method === "Page.captureScreenshot" && focused) throw new Error("no picture");
			return { data: "c2hvdA==" };
		};
		const { tabId } = await browser.openTab({ url: "https://example.com/feed", active: false, native: true }, context);
		assert.equal(focused, true);
		assert.deepEqual(await browser.capture({ tabId, native: true }, context), { dataUrl: "data:image/jpeg;base64,c2hvdA==" });
		assert.equal(focused, true);
	} finally {
		newTabStatus = "loading";
		onCommand = async () => ({});
		await browser.releaseNative({}, context);
		await close();
	}
});

test("the user's Cancel on the debugging bar keeps native input off until it is switched on again", async () => {
	const { browser, close } = await client();
	try {
		tabs.set(23, tab(23));
		const native = async () => (await browser.watch({ tabId: 23, native: true }, context)).reason;
		assert.equal(await native(), undefined);
		attached.delete(23);
		for (const listener of [...debuggerDetaches]) listener({ tabId: 23 }, "canceled_by_user");
		assert.equal(await native(), "declined");
		assert.equal(attached.has(23), false);
		await browser.releaseNative({ forget: true }, context);
		foreign.add(23);
		assert.equal(await native(), "busy");
		foreign.delete(23);
		attached.add(23);
		assert.equal(await native(), undefined);
	} finally {
		await browser.releaseNative({}, context);
		await close();
	}
});
