import { shallowRef } from "vue";
import { isFileUrl, isHttpUrl } from "../lib/urls.ts";
import { ext, type TabInfo } from "../platform/webext.ts";

interface TargetTab {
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
