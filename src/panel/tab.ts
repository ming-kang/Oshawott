import { shallowRef } from "vue";
import { isFileUrl, isHttpUrl } from "../lib/urls.ts";
import { ext, type TabInfo } from "../platform/webext.ts";

export interface TargetTab {
	readonly id: number;
	readonly title: string;
	readonly url: string;
	readonly favIconUrl?: string;
	readonly available: boolean;
}

const own = (tab: TabInfo) => (tab.url ?? "").startsWith(ext.runtime.getURL(""));

async function pick(): Promise<TabInfo | undefined> {
	const [active] = await ext.tabs.query({ active: true, currentWindow: true });
	if (active && !own(active)) return active;
	const others = (await ext.tabs.query({})).filter((tab) => !own(tab) && tab.id !== undefined);
	return others.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
}

function describe(tab: TabInfo): TargetTab {
	const url = tab.url ?? "";
	return {
		id: tab.id!,
		title: tab.title || url,
		url,
		...(tab.favIconUrl && /^(https?:|data:image\/)/.test(tab.favIconUrl) ? { favIconUrl: tab.favIconUrl } : {}),
		available: isHttpUrl(url) || isFileUrl(url),
	};
}

/** The web pages open in any window whose title or address has `query`, the latest used first. */
export async function findTabs(query: string, limit: number): Promise<TargetTab[]> {
	const needle = query.toLowerCase();
	return (await ext.tabs.query({})).filter((tab) => tab.id !== undefined && !own(tab))
		.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)).map(describe)
		.filter((tab) => tab.available && `${tab.title}\n${tab.url}`.toLowerCase().includes(needle)).slice(0, limit);
}

export async function showTab(tabId: number): Promise<void> {
	const { windowId } = await ext.tabs.update(tabId, { active: true });
	if (windowId !== undefined) await ext.windows.update(windowId, { focused: true });
}

export class TabTracker {
	readonly current = shallowRef<TargetTab>();
	#pending = 0;

	start() {
		const refresh = () => void this.refresh();
		ext.tabs.onActivated.addListener(refresh);
		ext.tabs.onUpdated.addListener((tabId, change) => {
			if (tabId === this.current.value?.id || change.status === "complete") refresh();
		});
		ext.tabs.onRemoved.addListener(refresh);
		addEventListener("focus", refresh);
		refresh();
	}

	async refresh() {
		const ticket = ++this.#pending;
		const tab = await pick().catch(() => undefined);
		if (ticket === this.#pending) this.current.value = tab?.id === undefined ? undefined : describe(tab);
	}
}
