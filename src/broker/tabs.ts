import type { Dialog, Tab } from "../contracts/browser.ts";
import { ext, type TabInfo } from "../platform/webext.ts";
import type { Debuggers } from "./cdp.ts";
import { dialogBlocks } from "./dialogs.ts";

const LOAD_TIMEOUT_MS = 15_000;
/** A navigation an action starts reaches the extension within ~70 ms in Chromium and Firefox. */
const NAVIGATION_START_MS = 200;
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

export const loadStartingSoon = (tabId: number) => loadEnded(tabId, { giveUpUnlessStartedMs: NAVIGATION_START_MS, closedTabEndsWait: true });
export const loadInProgress = (tabId: number) => loadEnded(tabId, { assumeLoading: true, closedTabEndsWait: true });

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

async function mute(tabId: number): Promise<void> {
	await ext.tabs.update(tabId, { muted: true }).catch(() => undefined);
}

/** Restores the sound of a tab this extension muted once the user turns to it. */
export async function unmuteShown({ tabId }: { tabId: number }): Promise<void> {
	const tab = await ext.tabs.get(tabId).catch(() => undefined);
	if (tab?.active && tab.mutedInfo?.muted && tab.mutedInfo.extensionId === ext.runtime.id) await ext.tabs.update(tabId, { muted: false }).catch(() => undefined);
}

export async function createTab(url: string, active: boolean): Promise<TabInfo> {
	const tab = await ext.tabs.create({ url, active });
	if (!active) await mute(tab.id!);
	return tab;
}

const SOURCES_KEPT = 200;

/** Which tab's page opened a tab: for a popup of a background tab, Chromium names the tab in front as `openerTabId`. */
export function tabSources(): (tab: TabInfo) => number | undefined {
	const sources = new Map<number, number>();
	ext.webNavigation.onCreatedNavigationTarget.addListener(({ tabId, sourceTabId }) => {
		sources.set(tabId, sourceTabId);
		if (sources.size > SOURCES_KEPT) sources.delete(sources.keys().next().value!);
	});
	return (tab) => sources.get(tab.id!) ?? tab.openerTabId;
}

interface Adoption { readonly opener: number; readonly tabIds: readonly number[]; readonly group?: number | undefined; readonly front?: number | undefined }

export async function adoptTabs(sourceOf: ReturnType<typeof tabSources>, { opener, tabIds, group, front }: Adoption): Promise<{ tabs: Tab[]; groupId?: number }> {
	const found = await Promise.all(tabIds.map((tabId) => ext.tabs.get(tabId).catch(() => undefined)));
	// The browser may also name the current tab as the opener of a blank one the user opened.
	const opened = found.filter((tab) => tab && sourceOf(tab) === opener && /^(https?|file|blob|data):|^about:blank$/.test(tab.url || "about:blank")) as TabInfo[];
	// Shown first and muted after, so the event of the browser showing the new tab cannot undo the muting.
	if (front !== undefined && opened.some(({ active }) => active)) await ext.tabs.update(front, { active: true }).catch(() => undefined);
	let groupId = group;
	for (const tab of opened) {
		if (front !== undefined) await mute(tab.id!);
		groupId = await groupTab(tab.id!, groupId, tab.windowId) ?? groupId;
	}
	return { tabs: opened.map(tabOf), ...(groupId === undefined ? {} : { groupId }) };
}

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
