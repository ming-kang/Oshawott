import type { Context } from "../lib/chord.ts";
import { within } from "../lib/time.ts";
import { isFileUrl } from "../lib/urls.ts";
import { ext, type TabInfo } from "../platform/webext.ts";

const GRANT_TIMEOUT_MS = 5 * 60_000;
const PROBE_MS = 1_000;
const SITE_ACCESS_REQUIRED = "Oshawott has no access to this site. Ask the user to grant site access in the browser prompt or the browser's extension settings, then retry.";
const LOCAL_FILE_ACCESS_REQUIRED =
	"Oshawott cannot read this local page. Ask the user to enable local file access in the browser's extension settings " +
	"(‘Allow access to file URLs’ in Chromium, or ‘Access local files on your computer’ in Firefox 153+), then retry. " +
	"The file must already be open as a regular document; built-in PDF viewers are not supported.";

export function missingSiteAccess(error: unknown): boolean {
	return /Missing host permission for the tab|Cannot access contents of the page|must request permission to access (?:this|the respective) host/i.test(String(error));
}

function canInject(tabId: number): Promise<boolean> {
	const probe = ext.scripting.executeScript({ target: { tabId }, func: () => true }).then(() => true, (error: unknown) => {
		if (missingSiteAccess(error)) return false;
		throw error;
	});
	return within(PROBE_MS, probe, () => false);
}

export async function accessRequired(tabId: number, cause: unknown): Promise<Error> {
	const tab = await ext.tabs.get(tabId).catch(() => undefined);
	return new Error(isFileUrl(tab?.url) ? LOCAL_FILE_ACCESS_REQUIRED : SITE_ACCESS_REQUIRED, { cause });
}

export async function siteAccess(tabId: number, context: Context): Promise<void> {
	const tab = await ext.tabs.get(tabId);
	if (isFileUrl(tab.url)) {
		// Old Firefox injects file:// pages without a grant the settings API would report (it says false even when
		// injection works).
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
		const added = () => check(ext.tabs.get(tabId));
		const removed = (id: number) => {
			if (id === tabId) finish(new Error(SITE_ACCESS_REQUIRED));
		};
		const timer = setTimeout(aborted, GRANT_TIMEOUT_MS);
		ext.permissions.onAdded.addListener(added);
		ext.tabs.onRemoved.addListener(removed);
		signal?.addEventListener("abort", aborted, { once: true });
		if (signal?.aborted) aborted();
		else check(tab);
	});
}
