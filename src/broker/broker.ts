import { Browser, type Dialog, type Tab } from "../contracts/browser.ts";
import { BrokerHost, type Principal } from "../contracts/hosts.ts";
import { type Context, createHost, defineFacet, type Host } from "../lib/chord.ts";
import { Serial } from "../lib/serial.ts";
import { isFileUrl } from "../platform/patterns.ts";
import { ext, type TabInfo } from "../platform/webext.ts";
import { Debuggers, type Observed } from "./cdp.ts";
import { WebRequests } from "./requests.ts";

export const WAKE_ALARM = "oshawott:wake";
/** While a run is active, a recovery alarm this far ahead (Chromium's minimum alarm delay is 30 s). */
const HEARTBEAT_MS = 60_000;

/** How long a navigation may take before the tools get the tab as it is. */
const LOAD_TIMEOUT_MS = 15_000;
/**
 * How long after an action a navigation it caused may still begin loading: one it starts reaches the extension within
 * ~70 ms in Chromium and Firefox. A load its requests lead to begins later, and is caught once they settle.
 */
const SETTLE_WINDOW_MS = 200;
const GROUP_TITLE = "Oshawott";
const GROUP_COLOR = "purple";
const SITE_ACCESS_TIMEOUT_MS = 5 * 60_000;
const SITE_ACCESS_PROBE_MS = 1_000;
const SITE_ACCESS_REQUIRED = "Oshawott has no access to this site. Ask the user to grant site access in the browser prompt or the browser's extension settings, then retry.";
const LOCAL_FILE_ACCESS_REQUIRED =
	"Oshawott cannot read this local page. Ask the user to enable local file access in the browser's extension settings " +
	"(‘Allow access to file URLs’ in Chromium, or ‘Access local files on your computer’ in Firefox 153+), then retry. " +
	"The file must already be open as a regular document; built-in PDF viewers are not supported.";
/** Chromium allows two captureVisibleTab calls a second; spacing them keeps a burst of screenshots from failing. */
const CAPTURE_SPACING_MS = 550;
const CAPTURE_QUOTA = /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/;
const JPEG = { format: "jpeg", quality: 85 };
/** Without storage.session: one id per broker lifetime, so closed tabs are still foreign after a restart. */
let sessionId: string | undefined;
let debuggers: Debuggers | undefined;
let webRequests: WebRequests | undefined;

function tabOf(tab: TabInfo): Tab {
	return {
		tabId: tab.id ?? -1,
		windowId: tab.windowId ?? -1,
		url: tab.url ?? "",
		title: tab.title ?? "",
		active: tab.active ?? false,
	};
}

const tabsOf = (tabs: readonly TabInfo[]) => tabs.map(tabOf);

interface LoadWait {
	/** The navigation to wait for, run once the listeners are attached. */
	trigger?: () => Promise<unknown>;
	/** The tab counts as loading: its next `complete` ends the wait, as does one it already reached. */
	loading?: boolean;
	/** Watch an action's side effects instead of a navigation: give up after this long without a load, count any `complete`, and let a closing tab end the wait. */
	settleMs?: number;
}

/** Waits for the tab's load, then returns the tab, so the next tool reads the new page, not the old one. */
async function waitForLoad(tabId: number, wait: LoadWait = {}): Promise<Tab> {
	await loadEnded(tabId, wait);
	return tabOf(await ext.tabs.get(tabId));
}

/** Waits for the tab's load; false when a settle window passed without one. */
async function loadEnded(tabId: number, { trigger, loading = false, settleMs }: LoadWait): Promise<boolean> {
	const watching = settleMs !== undefined;
	let listener: Parameters<typeof ext.tabs.onUpdated.addListener>[0] | undefined;
	let removed: Parameters<typeof ext.tabs.onRemoved.addListener>[0] | undefined;
	const timers: ReturnType<typeof setTimeout>[] = [];
	try {
		return await new Promise<boolean>((resolve, reject) => {
			let started = loading;
			listener = (id, change) => {
				if (id !== tabId) return;
				if (change.status === "loading") started = true;
				else if (change.status === "complete" && (started || watching)) resolve(true);
			};
			removed = (id) => {
				if (id !== tabId) return;
				if (watching) resolve(true);
				else reject(new Error(`Tab ${tabId} was closed while loading.`));
			};
			ext.tabs.onUpdated.addListener(listener);
			ext.tabs.onRemoved.addListener(removed);
			timers.push(setTimeout(() => resolve(true), LOAD_TIMEOUT_MS));
			if (watching) timers.push(setTimeout(() => { if (!started) resolve(false); }, settleMs));
			if (trigger) trigger().catch(reject);
			else {
				// Read after listening, so a load that finished (or began) before the listener was there is still seen.
				ext.tabs.get(tabId).then((tab) => {
					if (tab.status === "loading") started = true;
					else if (tab.status === "complete" && started) resolve(true);
				}, reject);
			}
		});
	} finally {
		for (const timer of timers) clearTimeout(timer);
		if (listener) ext.tabs.onUpdated.removeListener(listener);
		if (removed) ext.tabs.onRemoved.removeListener(removed);
	}
}

/** Puts the tab in `group` when it still exists, else in this extension's own group. Best-effort: returns undefined without. */
async function groupTab(tabId: number, group: number | null | undefined, windowId: number | undefined): Promise<number | undefined> {
	const groupApi = ext.tabs.group;
	if (!groupApi) return undefined;
	if (group !== null && group !== undefined) {
		try {
			return await groupApi.call(ext.tabs, { groupId: group, tabIds: [tabId] });
		} catch {
			// The stored group is gone: fall through to this extension's own group.
		}
	}
	try {
		const groupId = await groupApi.call(ext.tabs, {
			tabIds: [tabId],
			...(windowId === undefined ? {} : { createProperties: { windowId } }),
		});
		await ext.tabGroups?.update(groupId, { title: GROUP_TITLE, color: GROUP_COLOR }).catch(() => undefined);
		return groupId;
	} catch {
		return undefined;
	}
}

function missingSiteAccess(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /Missing host permission for the tab|Cannot access contents of the page|must request permission to access (?:this|the respective) host/i.test(message);
}

async function canInject(tabId: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			ext.scripting.executeScript({ target: { tabId }, func: () => true }).then(() => true, (error: unknown) => {
				if (missingSiteAccess(error)) return false;
				throw error;
			}),
			new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), SITE_ACCESS_PROBE_MS); }),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** The grant to blame when injection failed: file access for local documents, site access otherwise. */
async function accessRequired(tabId: number, cause: unknown): Promise<Error> {
	const tab = await ext.tabs.get(tabId).catch(() => undefined);
	return new Error(isFileUrl(tab?.url) ? LOCAL_FILE_ACCESS_REQUIRED : SITE_ACCESS_REQUIRED, { cause });
}

async function siteAccess(tabId: number, context: Context): Promise<void> {
	const tab = await ext.tabs.get(tabId);
	if (isFileUrl(tab.url)) {
		// A probe is the ground truth: old Firefox injects file:// pages without a grant the settings API would
		// report (it says false even when injection works); browsers that truly cannot inject get the error's steps.
		if (!(await canInject(tabId))) throw new Error(LOCAL_FILE_ACCESS_REQUIRED);
		return;
	}
	await new Promise<void>((resolve, reject) => {
		const signal = context.abortSignal;
		let finished = false;
		const finish = (error?: unknown) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			ext.permissions.onAdded.removeListener(added);
			ext.tabs.onRemoved.removeListener(removed);
			signal?.removeEventListener("abort", aborted);
			if (error) reject(error);
			else resolve();
		};
		const aborted = () => finish(new Error(SITE_ACCESS_REQUIRED));
		const check = (fetched: TabInfo | Promise<TabInfo>) => {
			void Promise.resolve(fetched).then(async (current) => {
				if (!current.url || !/^https?:\/\//i.test(current.url)) return true;
				const { protocol, hostname } = new URL(current.url);
				const granted = await ext.permissions.contains({ origins: [`${protocol}//${hostname}/*`] });
				return granted || canInject(tabId);
			}).then((granted) => {
				if (granted) finish();
			}, finish);
		};
		// The listener gets a permissions argument, so it asks for a fresh tab instead of reusing the first one.
		const added = () => check(ext.tabs.get(tabId));
		const removed = (id: number) => {
			if (id === tabId) finish(new Error(SITE_ACCESS_REQUIRED));
		};
		const timer = setTimeout(aborted, SITE_ACCESS_TIMEOUT_MS);
		ext.permissions.onAdded.addListener(added);
		ext.tabs.onRemoved.addListener(removed);
		signal?.addEventListener("abort", aborted, { once: true });
		if (signal?.aborted) aborted();
		else check(tab);
	});
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The error a page tool gets while a dialog freezes the page: none of its scripts, the page tools' included, run. */
function dialogBlocks(dialog: Dialog): string {
	const asked = dialog.type === "beforeunload" ? "a question whether to leave the page" : `a ${dialog.type} dialog: “${dialog.message}”`;
	return `The page shows ${asked}. It is frozen until the dialog is answered: answer it with page_dialog first.`;
}

/**
 * A load the debugger watches: a dialog that holds it up — a leave-page question, most often — ends the wait with
 * what page_dialog must answer, instead of the load timeout passing with the tab still where it was.
 */
async function loadUnlessDialog(native: Debuggers, tabId: number, loaded: Promise<Tab>): Promise<Tab> {
	loaded.catch(() => {});
	const stop = new AbortController();
	try {
		type Outcome = { tab: Tab } | { dialog: Dialog };
		const arrived = (): Promise<Outcome> => loaded.then((tab) => ({ tab }));
		const outcome = await Promise.race([
			arrived(),
			native.dialog(tabId, LOAD_TIMEOUT_MS, stop.signal).then((dialog): Outcome | Promise<Outcome> => (dialog ? { dialog } : arrived())),
		]);
		if ("dialog" in outcome) throw new Error(dialogBlocks(outcome.dialog));
		return outcome.tab;
	} finally {
		stop.abort();
	}
}

const captures = new Serial();
let lastCapture = 0;

/**
 * The visible tab of a window, checked to be `tabId` before and after: captureVisibleTab takes a window, not a tab,
 * so a switch during the capture would hand over whatever the user turned to. Such a capture is discarded.
 */
function captureVisible(tabId: number): Promise<string> {
	const capture = ext.tabs.captureVisibleTab;
	if (!capture) return Promise.reject(new Error("This browser cannot capture screenshots."));
	return captures.run(async () => {
		await sleep(Math.max(0, lastCapture + CAPTURE_SPACING_MS - Date.now()));
		let moved = false;
		let windowId: number | undefined;
		const activated = (info: { tabId: number; windowId: number }) => {
			if (info.windowId === windowId && info.tabId !== tabId) moved = true;
		};
		const updated = (id: number, change: { status?: string; url?: string }) => {
			if (id === tabId && (change.url !== undefined || change.status === "loading")) moved = true;
		};
		ext.tabs.onActivated.addListener(activated);
		ext.tabs.onUpdated.addListener(updated);
		try {
			const tab = await ext.tabs.get(tabId);
			windowId = tab.windowId;
			if (!tab.active || windowId === undefined) {
				throw new Error(`Tab ${tabId} is not visible: bring it to the front with tab_activate first.`);
			}
			let dataUrl: string;
			try {
				dataUrl = await capture.call(ext.tabs, windowId, JPEG);
			} catch (error) {
				if (!CAPTURE_QUOTA.test(String(error))) throw error;
				await sleep(1_000);
				dataUrl = await capture.call(ext.tabs, windowId, JPEG);
			} finally {
				lastCapture = Date.now();
			}
			const after = await ext.tabs.get(tabId);
			if (moved || !after.active || after.windowId !== windowId || after.url !== tab.url) {
				throw new Error(`Tab ${tabId} changed while it was being captured, so the picture was discarded: try again.`);
			}
			return dataUrl;
		} finally {
			ext.tabs.onActivated.removeListener(activated);
			ext.tabs.onUpdated.removeListener(updated);
		}
	});
}

/** The tab's picture: by id where the browser can (Firefox; the debugger), else from its window once it is checked. */
async function captureTab(tabId: number, native: boolean): Promise<string> {
	if (ext.tabs.captureTab) return ext.tabs.captureTab(tabId, JPEG);
	if (native && debuggers?.supported) {
		const tab = await ext.tabs.get(tabId);
		// The visible tab needs no debugger; a background one has no other way, so it attaches for it.
		const ready = debuggers.attached(tabId) || (!tab.active && (await debuggers.native(tabId)).reason === undefined);
		if (ready) {
			try {
				return await debuggers.capture(tabId);
			} catch (error) {
				if (!tab.active) {
					throw new Error(`Tab ${tabId} is in the background and gave no picture: bring it to the front with tab_activate first.`, { cause: error });
				}
			}
		}
	}
	return captureVisible(tabId);
}

/**
 * Runs in the page's own world, where its uncaught errors are seen (the extension's world never sees them), and hands
 * each to page.js as text under an event name only the two share.
 */
function watchPageErrors(name: string) {
	const send = (message: string) => document.dispatchEvent(new CustomEvent(name, { detail: message }));
	const describe = (value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : String(value));
	addEventListener("error", (event) => send(event.error == null ? event.message : describe(event.error)));
	addEventListener("unhandledrejection", (event) => send(`Unhandled rejection: ${describe(event.reason)}`));
}

async function injectPage(tabId: number) {
	try {
		const errors = `oshawott-${crypto.randomUUID()}`;
		const [first] = await ext.scripting.executeScript({
			target: { tabId },
			func: ((id: number, name: string) => {
				const page = globalThis as { __oshawottTabId?: number; __oshawottErrors?: string };
				page.__oshawottTabId = id;
				if (page.__oshawottErrors) return false;
				page.__oshawottErrors = name;
				return true;
			}) as (...args: never[]) => unknown,
			args: [tabId, errors],
		});
		// Once per document: a page.js already there keeps the watcher it has. page.js only listens for what the
		// watcher sends, so the two go in together.
		await Promise.all([
			first?.result === true && ext.scripting.executeScript({ target: { tabId }, world: "MAIN", func: watchPageErrors as (...args: never[]) => unknown, args: [errors] })
				.catch((error: unknown) => console.debug("[oshawott broker] page errors", tabId, error)),
			ext.scripting.executeScript({ target: { tabId }, files: ["page.js"] }),
		]);
	} catch (error) {
		if (missingSiteAccess(error)) throw await accessRequired(tabId, error);
		throw error;
	}
}

export async function armWake({ active, at }: { active: boolean; at?: number | undefined }) {
	const heartbeat = active ? Date.now() + HEARTBEAT_MS : undefined;
	const when = heartbeat === undefined ? at : at === undefined ? heartbeat : Math.min(heartbeat, at);
	if (when === undefined) await ext.alarms.clear(WAKE_ALARM);
	else await ext.alarms.create(WAKE_ALARM, { when });
}

export async function startBroker(context: Context): Promise<Host<Principal>> {
	const native = debuggers ??= new Debuggers();
	const requests = webRequests ??= new WebRequests();
	const host = createHost<Principal>({
		address: BrokerHost(),
		principal: { kind: "broker" },
		onError: (error) => console.debug("[oshawott broker]", error),
	});
	await host.load(
		[
			{
				name: "oshawott.broker",
				facet: defineFacet<Principal>((self) => {
					self.serve(Browser, (_params, principal) => {
						if (principal.kind !== "engine") throw new Error("Only the Engine uses the browser.");
						return {
							listTabs: async () => tabsOf(await ext.tabs.query({})),
							getTab: async ({ tabId }) => {
								const tab = await ext.tabs.get(tabId).catch(() => undefined);
								return tab ? tabOf(tab) : null;
							},
							activeTab: async ({ windowId }) => {
								const [tab] = await ext.tabs.query(
									windowId === undefined ? { active: true, lastFocusedWindow: true } : { active: true, windowId },
								);
								return tab ? tabOf(tab) : null;
							},
							openTab: async ({ url, active, group }) => {
								const tab = await ext.tabs.create({ url, active: active ?? true });
								const groupId = await groupTab(tab.id!, group, tab.windowId);
								const opened = await waitForLoad(tab.id!, { loading: true });
								return { ...opened, ...(groupId === undefined ? {} : { groupId }) };
							},
							navigateTab: ({ tabId, url, history }) => {
								const loaded = waitForLoad(tabId, {
									trigger: () => history === "back" ? ext.tabs.goBack(tabId)
										: history === "forward" ? ext.tabs.goForward(tabId)
											: history === "reload" ? ext.tabs.reload(tabId)
												: ext.tabs.update(tabId, { url: url! }),
								});
								return native.attached(tabId) ? loadUnlessDialog(native, tabId, loaded) : loaded;
							},
							activateTab: async ({ tabId }) => tabOf(await ext.tabs.update(tabId, { active: true })),
							closeTab: async ({ tabId }) => {
								await ext.tabs.remove(tabId);
								return null;
							},
							settle: async ({ tabId, cursor }) => {
								const begun = Date.now();
								const loaded = await loadEnded(tabId, { settleMs: SETTLE_WINDOW_MS });
								// A window that passed without a load counts toward the requests' quiet; a loaded page's own requests start after it.
								const quietSince = loaded ? Date.now() : begun;
								const observed: Observed = native.attached(tabId) ? await native.observe(tabId, cursor ?? native.cursor(tabId)!, quietSince)
									: cursor === undefined ? {} : await requests.observe(tabId, cursor, quietSince);
								// A load the requests led to — a form sent by fetch, then a redirect — ends the settle too; a frozen page loads nothing.
								if (!observed.dialog) await loadEnded(tabId, { loading: true, settleMs: 0 });
								return { tab: tabOf(await ext.tabs.get(tabId)), ...observed };
							},
							capture: async ({ tabId, native: wanted }) => ({ dataUrl: await captureTab(tabId, wanted === true) }),
							session: async () => {
								const store = ext.storage?.session;
								if (!store) return sessionId ??= crypto.randomUUID();
								const stored = await store.get("oshawott-session");
								if (typeof stored["oshawott-session"] === "string") return stored["oshawott-session"];
								const id = sessionId = crypto.randomUUID();
								await store.set({ "oshawott-session": id });
								return id;
							},
							attach: async ({ tabId }) => {
								await injectPage(tabId);
								return null;
							},
							siteAccess: async ({ tabId }, ctx) => {
								const dialog = native.openDialog(tabId);
								if (dialog) throw new Error(dialogBlocks(dialog));
								await siteAccess(tabId, ctx);
								return null;
							},
							armWake: async (wake) => {
								if (!wake.active) await native.release();
								await armWake(wake);
								return null;
							},
							watch: async ({ tabId, native: wanted }) => {
								const { reason } = wanted ? await native.native(tabId) : {};
								// The debugger sees what webRequest misses — a request a service worker answers — so it counts where attached.
								const cursor = native.attached(tabId) ? native.cursor(tabId) : requests.watch(tabId);
								return { ...(cursor === undefined ? {} : { cursor }), ...(reason === undefined ? {} : { reason }) };
							},
							input: ({ tabId, steps }) => native.input(tabId, steps),
							dialog: ({ tabId, waitMs }, ctx) => native.dialog(tabId, waitMs, ctx.abortSignal),
							answerDialog: async ({ tabId, accept, text }) => {
								await native.answerDialog(tabId, accept, text);
								return null;
							},
							releaseNative: async ({ forget }) => {
								await native.release({ forget });
								return null;
							},
							badge: async ({ text }) => {
								await ext.action.setBadgeBackgroundColor({ color: "#d97706" });
								await ext.action.setBadgeText({ text });
								return null;
							},
						};
					});
				}),
			},
		],
		context,
	);
	return host;
}
