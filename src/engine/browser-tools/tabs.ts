import { defineTool } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { HistoryMove, type Tab, tabFields, TabSchema } from "../../contracts/browser.ts";
import type { ToolDetails } from "../../contracts/tool-details.ts";
import { about } from "../../lib/chord.ts";
import { KeyedSerial } from "../../lib/serial.ts";
import { squash } from "../../lib/text.ts";
import { isHttpUrl } from "../../lib/urls.ts";
import { permissionTool } from "../permissions.ts";
import { bindOrigin, forgetTab, recordOpened, retarget } from "../target.ts";
import { BrowserCall, type BrowserToolsOptions, originOf, reply, siteOf } from "./call.ts";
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

function tabLine({ tabId, title, url, active, target }: Tab & { target: boolean }): string {
	const is = [active && "active", target && "target"].filter(Boolean).join(", ");
	return `${tabId} ${JSON.stringify(squash(title))} ${url}${is && ` (${is})`}`;
}

const shown = (tab: Tab, note?: string) => ({
	output: reply(note, JSON.stringify(tab)), structuredOutput: tab, details: { kind: "tab", tab } satisfies ToolDetails,
});

const namedTabId = int({ description: "Tab id from tabs_list or tab_open (the field is tabId)." });

export function tabTools(options: BrowserToolsOptions) {
	const openings = new KeyedSerial<number>();
	return [
		defineTool({
			name: "tabs_list",
			description: "List the open tabs, one a line: id, title, URL, which is active in its window, and which is the chat's target tab.",
			parameters: obj({}),
			structuredOutputSchema: arr(obj({ ...tabFields, target: bool() })),
			replay: "safe",
			execute: async (_args, api, context) => {
				const call = new BrowserCall(options, api, context);
				const [tabs, target] = await Promise.all([call.browser((browser) => browser.listTabs(context)), call.target()]);
				const listed = tabs.map((tab) => ({ ...tab, target: tab.tabId === target?.tabId }));
				return { output: reply(listed.map(tabLine).join("\n") || "No tabs are open."), structuredOutput: listed, details: { kind: "tabs_list", tabs } satisfies ToolDetails };
			},
		}),
		permissionTool(defineTool({
			name: "tab_open",
			description:
				"Open a URL in a new tab, in the background, and make it the target of the page tools; returns once the page has loaded. " +
				"To go somewhere in the tab you are already working in, use tab_navigate.",
			parameters: obj({ url: str({ description: URL_HELP }), active: opt(bool({ description: "Bring it to the front: only when the user is to see it. Default false." })) }),
			structuredOutputSchema: TabSchema,
			executionMode: "sequential",
			execute: async (args, api, context) => {
				const call = new BrowserCall(options, api, context);
				const url = openableUrl(args.url);
				return openings.run(api.conversationId, async () => {
					const group = (await call.target())?.groupId;
					const session = await call.browser((browser) => browser.session(context));
					const tab = await call.browser((browser) => browser.openTab({ url, active: args.active, group, native: options.nativeInput() }, context));
					call.claim(tab.tabId);
					await call.editTarget((doc) => {
						retarget(doc, tab.tabId, originOf(tab.url));
						recordOpened(doc, [{ tabId: tab.tabId, session }], tab.groupId);
					});
					return shown(tab);
				});
			},
		}), ({ url: raw }) => {
			const url = openableUrl(raw);
			return { capability: "tab:open", target: url, site: siteOf(url), place: originOf(url) ?? url };
		}),
		permissionTool(defineTool({
			name: "tab_navigate",
			description:
				"Load a URL in the tab, or move in its history; returns once the page has loaded, which has none of the " +
				"earlier refs.",
			parameters: obj({ url: opt(str({ description: URL_HELP })), history: opt(about(HistoryMove, "Instead of a url.")), tabId }),
			structuredOutputSchema: TabSchema,
			executionMode: "sequential",
			execute: async (args, api, context) => {
				const call = new BrowserCall(options, api, context);
				const { tab, note, isTarget } = await call.locate(args.tabId);
				const to = destinationOf(args);
				const { tabId } = tab;
				call.claim(tabId);
				const next = await call.browser((browser) => browser.navigateTab({ tabId, to, native: options.nativeInput() }, context));
				if (isTarget) await call.editTarget((doc) => bindOrigin(doc, originOf(next.url)));
				return shown(next, note);
			},
		}), async (args, { call }) => {
			const to = destinationOf(args);
			const { tab } = await call.locate(args.tabId);
			call.claim(tab.tabId);
			if ("url" in to) return { capability: "tab:navigate", target: to.url, site: siteOf(to.url), place: originOf(to.url) ?? to.url };
			return { capability: "tab:navigate", target: HISTORY_LABELS[to.history], site: siteOf(tab.url), place: originOf(tab.url) ?? tab.url };
		}),
		defineTool({
			name: "tab_activate",
			description: "Bring an open tab to the front, in place of what the user is looking at, and make it the target of the page tools: to show it to the user, or if " +
				"it does not work in the background. To work in a tab, pass its tabId instead.",
			parameters: obj({ tabId: namedTabId }),
			structuredOutputSchema: TabSchema,
			executionMode: "sequential",
			execute: async ({ tabId }, api, context) => {
				const call = new BrowserCall(options, api, context);
				const tab = await call.browser((browser) => browser.activateTab({ tabId }, context));
				await call.editTarget((doc) => retarget(doc, tab.tabId, originOf(tab.url)));
				return shown(tab);
			},
		}),
		permissionTool(defineTool({
			name: "tab_close",
			description: "Close a tab, by its tabId from tabs_list or tab_open. Closing a tab this chat did not open always asks for confirmation.",
			parameters: obj({ tabId: namedTabId }),
			structuredOutputSchema: obj({ closed: int() }),
			executionMode: "sequential",
			execute: async ({ tabId }, api, context) => {
				const call = new BrowserCall(options, api, context);
				const tab = await call.browser((browser) => browser.getTab({ tabId }, context));
				if (!tab) throw new Error(`No tab ${tabId}: tabs_list shows the open ones.`);
				call.claim(tabId);
				await call.browser((browser) => browser.closeTab({ tabId }, context));
				await call.editTarget((doc) => forgetTab(doc, tabId));
				return { output: reply(`Closed tab ${tabId}.`), structuredOutput: { closed: tabId } };
			},
		}), async ({ tabId: id }, { call, context }) => {
			const tab = await call.browser((browser) => browser.getTab({ tabId: id }, context));
			if (!tab) throw new Error(`No tab ${id}: tabs_list shows the open ones.`);
			call.claim(id);
			const session = await call.browser((browser) => browser.session(context));
			const owned = (await call.target())?.opened.some((item) => item.tabId === id && item.session === session) === true;
			return {
				capability: owned ? "tab:close-owned" : "tab:close-foreign",
				target: tab.title || tab.url, site: siteOf(tab.url), place: originOf(tab.url) ?? tab.url,
			};
		}),
	];
}
