import { Browser, type HistoryMove } from "../contracts/browser.ts";
import { BrokerHost, type Principal } from "../contracts/hosts.ts";
import { type Context, createHost, defineFacet, type Host } from "../lib/chord.ts";
import { ext } from "../platform/webext.ts";
import { Debuggers } from "./cdp.ts";
import { dialogBlocks } from "./dialogs.ts";
import { evaluateInPage } from "./evaluate.ts";
import { framesOf } from "./frames.ts";
import { injectPage } from "./inject.ts";
import { notify } from "./notices.ts";
import { refPrefixes } from "./ref-prefixes.ts";
import { WebRequests } from "./requests.ts";
import { Screenshots } from "./screenshots.ts";
import { browserSession } from "./session.ts";
import { siteAccess } from "./site-access.ts";
import { adoptTabs, createTab, groupTab, loadInProgress, loadStartingSoon, loadUnlessDialog, tabOf, tabSources, waitForLoad } from "./tabs.ts";
import { armWake } from "./wake.ts";

const BADGE_COLOR = "#d97706";

const HISTORY: Record<HistoryMove, (tabId: number) => Promise<unknown>> = {
	back: (tabId) => ext.tabs.goBack(tabId),
	forward: (tabId) => ext.tabs.goForward(tabId),
	reload: (tabId) => ext.tabs.reload(tabId),
};

const browserFacet = defineFacet<Principal>((self) => {
	const debuggers = new Debuggers();
	const requests = new WebRequests();
	const screenshots = new Screenshots(debuggers);
	const session = browserSession();
	const nextPrefix = refPrefixes();
	const sourceOf = tabSources();
	self.serve(Browser, (_params, principal) => {
		if (principal.kind !== "engine") throw new Error("Only the Engine uses the browser.");
		return {
			listTabs: async () => (await ext.tabs.query({})).map(tabOf),
			getTab: async ({ tabId }) => {
				const tab = await ext.tabs.get(tabId).catch(() => undefined);
				return tab ? tabOf(tab) : null;
			},
			activeTab: async () => {
				const [tab] = await ext.tabs.query({ active: true, lastFocusedWindow: true });
				return tab ? tabOf(tab) : null;
			},
			openTab: async ({ url, active = false, group, native }) => {
				const tab = await createTab(url, active);
				if (native && !active) await debuggers.native(tab.id!);
				const groupId = await groupTab(tab.id!, group, tab.windowId);
				const opened = await waitForLoad(tab.id!, { assumeLoading: true });
				return { ...opened, ...(groupId === undefined ? {} : { groupId }) };
			},
			adoptTabs: (adoption) => adoptTabs(sourceOf, adoption),
			navigateTab: async ({ tabId, to, native }) => {
				if (native && !(await ext.tabs.get(tabId)).active) await debuggers.native(tabId);
				const loaded = waitForLoad(tabId, { trigger: () => "url" in to ? ext.tabs.update(tabId, { url: to.url }) : HISTORY[to.history](tabId) });
				return debuggers.attached(tabId) ? loadUnlessDialog(debuggers, tabId, loaded) : loaded;
			},
			activateTab: async ({ tabId }) => tabOf(await ext.tabs.update(tabId, { active: true })),
			closeTab: async ({ tabId }) => {
				await ext.tabs.remove(tabId);
				return null;
			},
			settle: async ({ tabId, cursor }) => {
				const begun = Date.now();
				const loaded = await loadStartingSoon(tabId);
				const quietSince = loaded ? Date.now() : begun;
				const events = debuggers.attached(tabId) ? await debuggers.observe(tabId, cursor ?? debuggers.cursor(tabId)!, quietSince)
					: cursor === undefined ? {} : await requests.observe(tabId, cursor, quietSince);
				if (!events.dialog) await loadInProgress(tabId);
				return { tab: tabOf(await ext.tabs.get(tabId)), ...events };
			},
			capture: async ({ tabId, native }) => ({ dataUrl: await screenshots.capture(tabId, native === true) }),
			session,
			attach: async (frame) => {
				await injectPage(frame, nextPrefix);
				return null;
			},
			frames: ({ tabId, refs }) => framesOf(tabId, refs),
			siteAccess: async ({ tabId }, context) => {
				const dialog = debuggers.openDialog(tabId);
				if (dialog) throw new Error(dialogBlocks(dialog));
				await siteAccess(tabId, context);
				return null;
			},
			armWake: async (wake) => {
				if (!wake.active) await debuggers.release();
				await armWake(wake);
				return null;
			},
			watch: async ({ tabId, native }) => {
				const { reason } = native ? await debuggers.native(tabId) : {};
				// The debugger sees what webRequest misses: a request a service worker answers.
				const cursor = debuggers.attached(tabId) ? debuggers.cursor(tabId) : requests.watch(tabId);
				return { cursor, reason };
			},
			evaluate: ({ tabId, code }) => evaluateInPage(debuggers, tabId, code),
			input: ({ tabId, steps }) => debuggers.input(tabId, steps),
			dialog: ({ tabId, waitMs }, context) => debuggers.dialog(tabId, waitMs, context.abortSignal),
			answerDialog: async ({ tabId, accept, text }) => {
				await debuggers.answerDialog(tabId, accept, text);
				return null;
			},
			releaseNative: async ({ forget }) => {
				await debuggers.release({ forget });
				return null;
			},
			notify: async (notice) => {
				await notify(notice);
				return null;
			},
			badge: async ({ text }) => {
				await ext.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
				await ext.action.setBadgeText({ text });
				return null;
			},
		};
	});
});

export async function startBroker(context: Context): Promise<Host<Principal>> {
	const host = createHost<Principal>({
		address: BrokerHost(),
		principal: { kind: "broker" },
		onError: (error) => console.debug("[oshawott broker]", error),
	});
	await host.load([{ name: "oshawott.broker", facet: browserFacet }], context);
	return host;
}
