import { clip } from "../../lib/text.ts";
import { hostOf } from "../../lib/urls.ts";
import { t } from "../i18n/index.ts";
import { h } from "../ui.ts";
import { detailsOf, hostPathOf, joined, kvBody, type ToolArgs, type ToolBodyView, type ToolResult, type ToolView } from "./view.ts";

const tabIdMeta = (args: ToolArgs): string => (args.tabId !== undefined ? `#${args.tabId}` : "");
const tabsListBody = (_args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const list = detailsOf(result, "tabs_list")?.tabs;
	if (!list) return undefined;
	const rows = list.map((tab) =>
		h("div", { class: "tv-row" },
			h("span", { class: "tv-dot", "data-active": tab.active ? "true" : undefined }),
			h("span", { class: "tv-ref" }, `#${tab.tabId}`),
			h("span", { class: "tv-name" }, tab.title || hostOf(tab.url)),
			h("span", { class: "tv-meta mono" }, hostPathOf(tab.url)),
		));
	return {
		label: t("tool.tabCount", list.length),
		content: h("div", { class: "tool-view" }, h("div", { class: "tv-rows" }, ...rows)),
		copyText: result?.text,
	};
};

const tabOf = (result?: ToolResult) => detailsOf(result, "tab")?.tab;

const openedTabResultMeta = (result: ToolResult): string | undefined => {
	const tab = tabOf(result);
	return tab && joined(clip(tab.title, 36), hostOf(tab.url));
};

const openedTabBody = kvBody((args, result) => {
	const tab = tabOf(result);
	return [
		[t("tool.kv.title"), tab?.title],
		[t("tool.kv.url"), tab?.url ?? (typeof args.url === "string" ? args.url : undefined), true],
		[t("tool.kv.tab"), tab && `#${tab.tabId}`, true],
	];
});

export const tabViews: Record<string, ToolView> = {
	tabs_list: {
		icon: "tabs", label: () => t("tool.tabs"),
		resultMeta: (result) => {
			const list = detailsOf(result, "tabs_list")?.tabs;
			return list && t("tool.tabCount", list.length);
		},
		body: tabsListBody,
	},
	tab_open: { icon: "external", label: () => t("tool.open"), argsMeta: (args) => hostPathOf(args.url), resultMeta: openedTabResultMeta, body: openedTabBody },
	tab_navigate: {
		icon: (args) => (args.back === true || args.history === "back" ? "back"
			: args.history === "forward" ? "forward" : args.history === "reload" ? "refresh" : "globe"),
		label: (args) => t(args.back === true || args.history === "back" ? "tool.back"
			: args.history === "forward" ? "tool.forward" : args.history === "reload" ? "tool.reload" : "tool.navigate"),
		argsMeta: (args) => (args.back === true || args.history !== undefined ? "" : hostPathOf(args.url)),
		resultMeta: openedTabResultMeta,
		body: openedTabBody,
	},
	tab_activate: {
		icon: "tabs", label: () => t("tool.activate"), argsMeta: tabIdMeta,
		resultMeta: (result) => {
			const tab = tabOf(result);
			return tab && clip(tab.title || hostOf(tab.url), 48);
		},
		body: kvBody((args, result) => {
			const tab = tabOf(result);
			return [
				[t("tool.kv.tab"), tabIdMeta(args), true],
				[t("tool.kv.title"), tab?.title],
				[t("tool.kv.url"), tab?.url, true],
			];
		}),
	},
	tab_close: {
		icon: "x", label: () => t("tool.close"), argsMeta: tabIdMeta,
		body: kvBody((args, result) => [
			[t("tool.kv.tab"), tabIdMeta(args), true],
			[t("tool.kv.status"), result && !result.isError ? result.text : undefined],
		]),
	},
};
