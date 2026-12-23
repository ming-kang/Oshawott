import { t } from "../i18n/index.ts";
import type { IconName } from "../ui.ts";
import { bashView } from "./bash.ts";
import { codemodeView } from "./codemode.ts";
import { fileViews } from "./files.ts";
import { pageViews } from "./page.ts";
import { tabViews } from "./tabs.ts";
import type { ToolArgs, ToolView } from "./view.ts";

interface ToolLook {
	icon: IconName;
	label: string;
	meta?: string;
}

const VIEWS: Record<string, ToolView> = { ...pageViews, ...tabViews, ...fileViews, bash: bashView, codemode: codemodeView, page_evaluate: { ...codemodeView, label: () => t("tool.evaluate") } };

export function toolViewFor(name: string): ToolView | undefined {
	return Object.hasOwn(VIEWS, name) ? VIEWS[name] : undefined;
}

export function toolLook(name: string, args: ToolArgs): ToolLook {
	const view = toolViewFor(name);
	if (!view) return { icon: "tool", label: name };
	const icon = typeof view.icon === "function" ? view.icon(args) : view.icon;
	const label = typeof view.label === "function" ? view.label(args) : view.label;
	const meta = view.argsMeta?.(args);
	return meta === undefined ? { icon, label } : { icon, label, meta };
}
