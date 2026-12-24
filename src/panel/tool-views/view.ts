import type { ImageContent } from "@earendil-works/pi-ai";
import type { ToolDiagnostic } from "@earendil-works/pi-durable";
import { readToolDetails, TOOL_PREVIEW_CHARS, type ToolDetails } from "../../contracts/tool-details.ts";
import { clip } from "../../lib/text.ts";
import { hostOf } from "../../lib/urls.ts";
import { resolvePath, WORKSPACE } from "../../lib/workspace-path.ts";
import { t } from "../i18n/index.ts";
import { h, type IconName } from "../ui.ts";

export interface ToolResult {
	readonly text: string;
	readonly isError: boolean;
	readonly details?: unknown;
	readonly diagnostics?: readonly ToolDiagnostic[];
	readonly images?: readonly ImageContent[];
}

export interface ToolBodyView {
	readonly content: Node;
	readonly copyText?: string;
}

export type ToolArgs = Record<string, unknown>;

export interface ToolView {
	readonly icon: IconName | ((args: ToolArgs) => IconName);
	readonly label: string | ((args: ToolArgs) => string);
	readonly argsMeta?: (args: ToolArgs) => string | undefined;
	readonly resultMeta?: (result: ToolResult, argsMeta: string) => string | undefined;
	readonly savedFile?: (args: ToolArgs) => unknown;
	readonly body?: (args: ToolArgs, result?: ToolResult) => ToolBodyView | undefined;
}

export const savedFilePath = (path: unknown): string | undefined => (typeof path === "string" && path ? resolvePath(WORKSPACE, path) : undefined);

export const clampedText = (text: string): string => (text.length > TOOL_PREVIEW_CHARS ? `${text.slice(0, TOOL_PREVIEW_CHARS)}\n…` : text);
export const joined = (...parts: (string | undefined)[]): string | undefined => parts.filter(Boolean).join(" · ") || undefined;

export function detailsOf<K extends ToolDetails["kind"]>(result: ToolResult | undefined, kind: K) {
	return result && !result.isError ? readToolDetails(result.details, kind) : undefined;
}

export function hostPathOf(url: unknown): string {
	const raw = String(url ?? "");
	try {
		const parsed = new URL(raw);
		const suffix = parsed.pathname === "/" && !parsed.search ? "" : `${parsed.pathname}${parsed.search}`;
		return clip(`${parsed.host}${suffix}`, 44);
	} catch {
		return hostOf(url);
	}
}

export function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export type KvRow = readonly [string, string | undefined, boolean?];

export function kvRows(rows: readonly KvRow[]): HTMLElement | undefined {
	const present = rows.filter((row): row is readonly [string, string, boolean?] => row[1] !== undefined && row[1] !== "");
	if (!present.length) return undefined;
	return h("div", { class: "tv-kv" }, ...present.map(([key, value, mono]) =>
		h("div", { class: "tv-kv-row" },
			h("span", { class: "tv-kv-key" }, key),
			h("span", { class: mono ? "tv-kv-val mono" : "tv-kv-val" }, value),
		),
	));
}

export const stacked = (...blocks: Node[]) => h("div", { class: "tv-stack" }, ...blocks);

export const pictures = (result: ToolResult | undefined): Node[] => (result?.images ?? []).map(({ data, mimeType }) => {
	const button = h("button", { class: "tool-picture", type: "button", title: t("tool.zoom"), "aria-label": t("tool.zoom"), "aria-pressed": "false" },
		h("img", { src: `data:${mimeType};base64,${data}`, alt: "" }));
	button.addEventListener("click", () => button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true")));
	return button;
});

export function withError(content: Node | undefined, result: ToolResult | undefined): Node | undefined {
	if (!result?.isError) return content;
	const errorPre = h("pre", { class: "tool-raw-pre error" }, clampedText(result.text));
	return content ? stacked(content, errorPre) : errorPre;
}

export const kvBody = (buildRows: (args: ToolArgs, result?: ToolResult) => readonly KvRow[]) => (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const kv = kvRows(buildRows(args, result));
	const view = kv ? h("div", { class: "tool-view" }, kv) : undefined;
	const content = withError(view, result);
	if (!content) return undefined;
	return {
		content,
		copyText: result?.text || JSON.stringify(args, null, 2),
	};
};
