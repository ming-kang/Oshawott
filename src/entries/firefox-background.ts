import { MESSAGES } from "../contracts/hosts.ts";
import { startBroker } from "../broker/broker.ts";
import { runEngine } from "../engine/browser.ts";
import { BACKGROUND_CONTEXT, memoryLinkPair } from "../lib/chord.ts";
import { ext } from "../platform/webext.ts";

const context = BACKGROUND_CONTEXT;
const broker = startBroker(context);

// Listeners at the top level, synchronously: they are what wakes this page.
ext.runtime.onMessage.addListener((message) => {
	if ((message as { type?: unknown } | null)?.type === MESSAGES.ensureEngine) return Promise.resolve({ ok: true });
	return undefined;
});
ext.alarms.onAlarm.addListener(() => {
	// Waking this page started the Engine, which resumes on open.
});
ext.action.onClicked.addListener(() => void (ext.sidebarAction?.toggle?.() ?? ext.sidebarAction?.open()));
// WebDriver cannot reach extension pages.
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
