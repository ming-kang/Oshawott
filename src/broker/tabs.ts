import type { Dialog, Tab } from "../contracts/browser.ts";
import { ext, type TabInfo } from "../platform/webext.ts";
import type { Debuggers } from "./cdp.ts";
import { dialogBlocks } from "./dialogs.ts";

const LOAD_TIMEOUT_MS = 15_000;
/** A navigation an action starts reaches the extension within ~70 ms in Chromium and Firefox. */
const SETTLE_WINDOW_MS = 200;
const GROUP_TITLE = "Oshawott";
const GROUP_COLOR = "purple";

export const tabOf = (tab: TabInfo): Tab => ({
	tabId: tab.id ?? -1,
	windowId: tab.windowId ?? -1,
	url: tab.url ?? "",
	title: tab.title ?? "",
	active: tab.active ?? false,
});

interface LoadWait {
	trigger?: () => Promise<unknown>;
	assumeLoading?: boolean;
	giveUpUnlessStartedMs?: number;
	closedTabEndsWait?: boolean;
}

export async function waitForLoad(tabId: number, wait: LoadWait = {}): Promise<Tab> {
	await loadEnded(tabId, wait);
	return tabOf(await ext.tabs.get(tabId));
}

async function loadEnded(tabId: number, { trigger, assumeLoading = false, giveUpUnlessStartedMs, closedTabEndsWait = false }: LoadWait): Promise<boolean> {
	const anyCompleteEndsWait = giveUpUnlessStartedMs !== undefined;
	let listener: Parameters<typeof ext.tabs.onUpdated.addListener>[0] | undefined;
	let removed: Parameters<typeof ext.tabs.onRemoved.addListener>[0] | undefined;
	const timers: ReturnType<typeof setTimeout>[] = [];
	try {
		return await new Promise<boolean>((resolve, reject) => {
			let started = assumeLoading;
			listener = (id, change) => {
				if (id !== tabId) return;
				if (change.status === "loading") started = true;
				else if (change.status === "complete" && (started || anyCompleteEndsWait)) resolve(true);
			};
			removed = (id) => {
				if (id !== tabId) return;
				if (closedTabEndsWait) resolve(true);
				else reject(new Error(`Tab ${tabId} was closed while loading.`));
			};
			ext.tabs.onUpdated.addListener(listener);
			ext.tabs.onRemoved.addListener(removed);
			timers.push(setTimeout(() => resolve(true), LOAD_TIMEOUT_MS));
			if (giveUpUnlessStartedMs !== undefined) timers.push(setTimeout(() => { if (!started) resolve(false); }, giveUpUnlessStartedMs));
			if (trigger) trigger().catch(reject);
			else {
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

export const loadStartingSoon = (tabId: number) => loadEnded(tabId, { giveUpUnlessStartedMs: SETTLE_WINDOW_MS, closedTabEndsWait: true });
export const loadInProgress = (tabId: number) => loadEnded(tabId, { assumeLoading: true, closedTabEndsWait: true });

/** Fails when the page asks whether to leave it instead of loading. */
export async function loadUnlessDialog(native: Debuggers, tabId: number, loaded: Promise<Tab>): Promise<Tab> {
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

/** Puts the tab in `group` when it still exists, else in this extension's own group. */
export async function groupTab(tabId: number, group: number | undefined, windowId: number | undefined): Promise<number | undefined> {
	const groupApi = ext.tabs.group;
	if (!groupApi) return undefined;
	if (group !== undefined) {
		try {
			return await groupApi.call(ext.tabs, { groupId: group, tabIds: [tabId] });
		} catch {}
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
