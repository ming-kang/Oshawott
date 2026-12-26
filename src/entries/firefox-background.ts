import { MESSAGES } from "../contracts/hosts.ts";
import { startBroker } from "../broker/broker.ts";
import { handleNoticeClicks } from "../broker/notices.ts";
import { offerQuotes } from "../broker/quotes.ts";
import { unmuteShown } from "../broker/tabs.ts";
import { runEngine } from "../engine/browser.ts";
import { BACKGROUND_CONTEXT, memoryLinkPair } from "../lib/chord.ts";
import { ext } from "../platform/webext.ts";

const context = BACKGROUND_CONTEXT;
const broker = startBroker(context);

ext.runtime.onMessage.addListener((message) => {
	if ((message as { type?: unknown } | null)?.type === MESSAGES.ensureEngine) return Promise.resolve({ ok: true });
	return undefined;
});
handleNoticeClicks();
offerQuotes();
ext.tabs.onActivated.addListener((shown) => void unmuteShown(shown));
const startingThisPageResumesTheEngine = () => {};
ext.alarms.onAlarm.addListener(startingThisPageResumesTheEngine);
ext.action.onClicked.addListener(() => void (ext.sidebarAction?.toggle?.() ?? ext.sidebarAction?.open()));
if (__OSHAWOTT_DEV__) {
	ext.runtime.onInstalled.addListener(async () => {
		const tab = (await ext.tabs.query({})).find((t) => t.url?.includes("oshawott-selftest"));
		if (tab?.url) void ext.tabs.create({ url: `panel.html?selftest=${encodeURIComponent(new URL(tab.url).origin)}` });
	});
}

void runEngine({
	broker: async () => {
		const [engineEnd, brokerEnd] = memoryLinkPair();
		(await broker).accept(brokerEnd, { principal: { kind: "engine" }, trusted: true }, context);
		return engineEnd;
	},
});
