import type { ToolDiagnostic } from "@earendil-works/pi-durable";
import { readToolDetails, TOOL_PREVIEW_CHARS, type ToolDetails } from "../../contracts/tool-details.ts";
import { clip } from "../../lib/text.ts";
import { hostOf } from "../../lib/urls.ts";
import { h, type IconName } from "../ui.ts";

export interface ToolResult {
	readonly text: string;
	readonly isError: boolean;
	readonly details?: unknown;
	readonly diagnostics?: readonly ToolDiagnostic[];
}

export interface ToolBodyView {
	readonly label?: string;
	readonly content: Node;
	readonly copyText?: string;
}

export type ToolArgs = Record<string, unknown>;

export interface ToolView {
	readonly icon: IconName | ((args: ToolArgs) => IconName);
	readonly label: string | ((args: ToolArgs) => string);
	readonly argsMeta?: (args: ToolArgs) => string | undefined;
	/** Asked only for a result that is not an error. */
	readonly resultMeta?: (result: ToolResult, argsMeta: string) => string | undefined;
	/** The path of the file a successful call saved. */
	readonly savedFile?: (args: ToolArgs) => unknown;
	readonly body?: (args: ToolArgs, result?: ToolResult) => ToolBodyView | undefined;
}

/** A tool's path argument relative to `/workspace`, as the panel's file calls take it. */
export function chatFilePath(path: unknown): string | undefined {
	if (typeof path !== "string") return undefined;
	const relative = path.replace(/^\/workspace\//, "").replace(/^\.\//, "");
	return relative.split("/").some((part) => !part || part === "." || part === "..") ? undefined : relative;
}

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

export type KvRow = readonly [string, Node | string | undefined, boolean?];

export function kvRows(rows: readonly KvRow[]): HTMLElement | undefined {
	const present = rows.filter((row): row is readonly [string, Node | string, boolean?] => row[1] !== undefined && row[1] !== "");
	if (!present.length) return undefined;
	return h("div", { class: "tv-kv" }, ...present.map(([key, value, mono]) =>
		h("div", { class: "tv-kv-row" },
			h("span", { class: "tv-kv-key" }, key),
			h("span", { class: mono ? "tv-kv-val mono" : "tv-kv-val" }, value),
		),
	));
}

export function withError(content: Node | undefined, result: ToolResult | undefined): Node | undefined {
	if (!result?.isError) return content;
	const errorPre = h("pre", { class: "tool-raw-pre error" }, clampedText(result.text));
	if (!content) return errorPre;
	return h("div", { class: "tv-stack" }, content, h("div", { class: "tool-divider" }), errorPre);
}

export const kvBody = (
	buildRows: (args: ToolArgs, result?: ToolResult) => readonly KvRow[],
	labelOf?: (args: ToolArgs, result?: ToolResult) => string | undefined,
) => (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const kv = kvRows(buildRows(args, result));
	const view = kv ? h("div", { class: "tool-view" }, kv) : undefined;
	const content = withError(view, result);
	if (!content) return undefined;
	return {
		label: labelOf?.(args, result),
		content,
		copyText: result?.text || JSON.stringify(args, null, 2),
	};
};
