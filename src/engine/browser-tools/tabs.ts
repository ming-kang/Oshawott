import { defineTool } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { HistoryMove, type Tab, TabSchema } from "../../contracts/browser.ts";
import type { ToolDetails } from "../../contracts/tool-details.ts";
import { about } from "../../lib/chord.ts";
import { KeyedSerial } from "../../lib/serial.ts";
import { isHttpUrl } from "../../lib/urls.ts";
import { withdrawApproval } from "../approvals.ts";
import { bindOrigin, forgetTab, recordOpened, retarget } from "../target.ts";
import { BrowserCall, type BrowserToolsOptions, originOf, reply } from "./call.ts";
import { tabId } from "./params.ts";

const URL_HELP = "http or https; a bare host such as example.com or localhost:3000 opens as https.";
const HISTORY_LABELS: Record<HistoryMove, string> = { back: "← back", forward: "→ forward", reload: "↻ reload" };

function openableUrl(raw: string): string {
	// `localhost:3000` alone parses with protocol "localhost:".
	const bare = !raw.includes("://");
	const url = URL.parse(bare ? `https://${raw}` : raw);
	if (!url || !isHttpUrl(url) || (bare && !url.hostname.includes(".") && url.hostname !== "localhost")) {
		throw new Error(`Only http and https URLs can be opened: ${raw}`);
	}
	return url.href;
}

function destinationOf({ url, history }: { url?: string; history?: HistoryMove }): { url: string } | { history: HistoryMove } {
	if (url !== undefined && history === undefined) return { url: openableUrl(url) };
	if (history !== undefined && url === undefined) return { history };
	throw new Error("Pass either url or history.");
}

const shown = (tab: Tab, note?: string) => ({
	output: reply(note, JSON.stringify(tab)), structuredOutput: tab, details: { kind: "tab", tab } satisfies ToolDetails,
});

export function tabTools(options: BrowserToolsOptions) {
	const openings = new KeyedSerial<number>();
	return [
		defineTool({
			name: "tabs_list",
			description: "List the open tabs: id, window, URL, title, and whether each is active.",
			parameters: obj({}),
			structuredOutputSchema: arr(TabSchema),
			replay: "safe",
			execute: async (_args, api, context) => {
				const tabs = await new BrowserCall(options, api, context).browser((browser) => browser.listTabs(context));
				return { output: reply(JSON.stringify(tabs)), structuredOutput: tabs, details: { kind: "tabs_list", tabs } satisfies ToolDetails };
			},
		}),
		defineTool({
			name: "tab_open",
			description:
				"Open a URL in a new tab and make it the target of the page tools; returns once the page has loaded. " +
				"To go somewhere in the tab you are already working in, use tab_navigate.",
			parameters: obj({ url: str({ description: URL_HELP }), active: opt(bool({ description: "Default true: bring it to the front." })) }),
			structuredOutputSchema: TabSchema,
			executionMode: "sequential",
			cancel: withdrawApproval,
			execute: async (args, api, context) => {
				const call = new BrowserCall(options, api, context);
				const url = openableUrl(args.url);
				const park = await call.approve(options.confirmActions(), { tool: "tab_open", target: url, url });
				if (park) return park;
				return openings.run(api.conversationId, async () => {
					const group = (await call.target())?.groupId;
					const session = await call.browser((browser) => browser.session(context));
					const tab = await call.browser((browser) => browser.openTab({ url, active: args.active, group, native: options.nativeInput() }, context));
					await call.editTarget((doc) => {
						retarget(doc, tab.tabId, originOf(tab.url));
						recordOpened(doc, [{ tabId: tab.tabId, session }], tab.groupId);
					});
					return shown(tab);
				});
			},
		}),
		defineTool({
			name: "tab_navigate",
			description:
				"Load a URL in the tab, or move in its history; returns once the page has loaded, which has none of the " +
				"earlier refs.",
			parameters: obj({ url: opt(str({ description: URL_HELP })), history: opt(about(HistoryMove, "Instead of a url.")), tabId }),
			structuredOutputSchema: TabSchema,
			executionMode: "sequential",
			cancel: withdrawApproval,
			execute: async (args, api, context) => {
				const call = new BrowserCall(options, api, context);
				const { tab, note, isTarget } = await call.locate(args.tabId);
				const to = destinationOf(args);
				const { tabId } = tab;
				const park = await call.approve(options.confirmActions(), "url" in to
					? { tool: "tab_navigate", target: to.url, url: to.url, note }
					: { tool: "tab_navigate", target: HISTORY_LABELS[to.history], url: tab.url, once: to.history !== "reload", note });
				if (park) return park;
				const next = await call.browser((browser) => browser.navigateTab({ tabId, to, native: options.nativeInput() }, context));
				if (isTarget) await call.editTarget((doc) => bindOrigin(doc, originOf(next.url)));
				return shown(next, note);
			},
		}),
		defineTool({
			name: "tab_activate",
			description: "Make an open tab the target of the page tools and bring it to the front.",
			parameters: obj({ tabId: int() }),
			structuredOutputSchema: TabSchema,
			executionMode: "sequential",
			execute: async ({ tabId }, api, context) => {
				const call = new BrowserCall(options, api, context);
				const tab = await call.browser((browser) => browser.activateTab({ tabId }, context));
				await call.editTarget((doc) => retarget(doc, tab.tabId, originOf(tab.url)));
				return shown(tab);
			},
		}),
		defineTool({
			name: "tab_close",
			description: "Close a tab, by id. Closing a tab this chat did not open always asks for confirmation.",
			parameters: obj({ tabId: int() }),
			structuredOutputSchema: obj({ closed: int() }),
			executionMode: "sequential",
			cancel: withdrawApproval,
			execute: async ({ tabId }, api, context) => {
				const call = new BrowserCall(options, api, context);
				const tab = await call.browser((browser) => browser.getTab({ tabId }, context));
				if (!tab) throw new Error(`No tab ${tabId}: tabs_list shows the open ones.`);
				const session = await call.browser((browser) => browser.session(context));
				const owned = (await call.target())?.opened.some((item) => item.tabId === tabId && item.session === session) === true;
				const park = await call.approve(!owned || options.confirmActions(), { tool: "tab_close", target: tab.title || tab.url, url: tab.url, once: true });
				if (park) return park;
				await call.browser((browser) => browser.closeTab({ tabId }, context));
				await call.editTarget((doc) => forgetTab(doc, tabId));
				return { output: reply(`Closed tab ${tabId}.`), structuredOutput: { closed: tabId } };
			},
		}),
	];
}
