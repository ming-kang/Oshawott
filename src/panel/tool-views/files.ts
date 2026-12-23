import { formatBytes } from "../../lib/bytes.ts";
import { languageForPath } from "../file-preview.ts";
import { t } from "../i18n/index.ts";
import { prettyJson } from "../json.ts";
import { codeBlock } from "../tool-highlight.ts";
import { h } from "../ui.ts";
import { clampedText, count, detailsOf, hostPathOf, joined, kvRows, record, type ToolArgs, type ToolBodyView, type ToolResult, type ToolView, withError } from "./view.ts";

const pathMeta = (args: ToolArgs): string => String(args.path ?? "");
const fetchStatusMeta = (details: unknown): string | undefined => {
	const http = record(record(details)?.http);
	return http && count(http.status) && http.status >= 100 && http.status <= 599 && count(http.bytes)
		? `HTTP ${http.status} · ${formatBytes(http.bytes)}` : undefined;
};

const fetchBody = (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const url = typeof args.url === "string" ? args.url : "";
	const method = typeof args.method === "string" ? args.method : "GET";
	const saveTo = typeof args.saveTo === "string" ? args.saveTo : undefined;
	if (!result) {
		const kv = kvRows([[method, url || undefined, true], ["saveTo", saveTo, true]]);
		return kv ? { label: hostPathOf(url) || undefined, content: h("div", { class: "tool-view" }, kv), copyText: url } : undefined;
	}
	if (result.isError) {
		const kv = kvRows([[method, url || undefined, true], ["saveTo", saveTo, true]]);
		const content = withError(kv ? h("div", { class: "tool-view" }, kv) : undefined, result);
		return content ? { label: hostPathOf(url) || undefined, content, copyText: result.text } : undefined;
	}
	const details = detailsOf(result, "fetch");
	if (!details) return undefined;
	const rest = details.preview.trim();
	const pretty = rest ? prettyJson(rest) : undefined;
	const content = h("div", { class: "tool-view" },
		url ? h("div", { class: "tv-url" }, `${method !== "GET" ? `${method} ` : ""}${url}`) : null,
		h("div", { class: "tv-status" }, details.headline),
		rest ? (pretty !== undefined ? codeBlock(clampedText(pretty), "json", "tool-code") : h("pre", { class: "tv-preview" }, clampedText(rest))) : null,
	);
	return { label: fetchStatusMeta(result.details) ?? (hostPathOf(url) || undefined), content, copyText: result.text };
};

const lsBody = (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const listing = detailsOf(result, "ls");
	if (!listing) return undefined;
	const content = h("div", { class: "tool-view" },
		!listing.entries.length ? h("div", { class: "tv-meta" }, result?.text ?? "")
			: h("div", { class: "tv-rows" },
				...listing.entries.map((entry) => h("div", { class: "tv-row" },
					h("span", { class: entry.kind === "directory" ? "tv-name mono dir" : "tv-name mono" }, entry.kind === "directory" ? `${entry.path}/` : entry.path),
					entry.kind === "file" ? h("span", { class: "tv-size" }, formatBytes(entry.size)) : null,
				)),
				listing.limit ? h("div", { class: "tv-note" }, `[Stopped at ${listing.limit} entries.]`) : null,
			),
	);
	return { label: String(args.path ?? "/workspace"), content, copyText: result?.text };
};

const readBody = (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	if (!result || result.isError) return undefined;
	const path = String(args.path ?? "");
	const language = path ? languageForPath(path) : undefined;
	const notes = (result.diagnostics ?? []).map((diagnostic) => diagnostic.message).filter(Boolean);
	const body = result.text
		? codeBlock(clampedText(result.text), language, "tool-code")
		: h("div", { class: "tool-view" }, h("div", { class: "tv-note" }, notes[0] ?? t("tool.emptyFile")));
	const extraNotes = result.text && notes.length ? h("div", { class: "tv-footer-note" }, notes.join(" · ")) : null;
	return {
		label: path || undefined,
		content: extraNotes ? h("div", { class: "tv-stack" }, body, extraNotes) : body,
		copyText: result.text,
	};
};

const writeBody = (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	if (typeof args.content !== "string") return undefined;
	const path = String(args.path ?? "");
	const language = path ? languageForPath(path) : undefined;
	const bytes = new TextEncoder().encode(args.content).length;
	const body = args.content
		? codeBlock(clampedText(args.content), language, "tool-code")
		: h("div", { class: "tool-view" }, h("div", { class: "tv-note" }, t("tool.emptyFile")));
	const content = withError(body, result);
	if (!content) return undefined;
	return {
		label: joined(path, formatBytes(bytes)),
		content,
		copyText: args.content,
	};
};

function renderDiffLines(diff: string): HTMLElement {
	const lines = diff.split("\n");
	return h("div", { class: "tv-diff" }, ...lines.map((line) => {
		const prefix = line[0];
		const trimmed = line.trim();
		if (trimmed === "..." || trimmed === "---") {
			return h("div", { class: "tv-diff-line", "data-kind": "gap" }, h("span", { class: "tv-diff-code" }, "…"));
		}
		const kind = prefix === "+" ? "add" : prefix === "-" ? "del" : "ctx";
		const match = /^[ +\-](\s*\d+|\s+)\s(.*)$/.exec(line);
		const num = match?.[1]?.trim() ?? "";
		const code = match ? match[2]! : (prefix === "+" || prefix === "-" || prefix === " " ? line.slice(1) : line);
		return h("div", { class: "tv-diff-line", "data-kind": kind },
			h("span", { class: "tv-diff-sign" }, prefix === "+" || prefix === "-" ? prefix : " "),
			num ? h("span", { class: "tv-diff-num" }, num) : null,
			h("span", { class: "tv-diff-code" }, code || " "),
		);
	}));
}

function editsToDiff(edits: unknown): string | undefined {
	if (!Array.isArray(edits) || !edits.length) return undefined;
	const chunks: string[] = [];
	for (const entry of edits) {
		const item = record(entry);
		if (!item || typeof item.oldText !== "string" || typeof item.newText !== "string") continue;
		for (const line of item.oldText.split("\n")) chunks.push(`- ${line}`);
		for (const line of item.newText.split("\n")) chunks.push(`+ ${line}`);
		chunks.push("...");
	}
	if (chunks.at(-1) === "...") chunks.pop();
	return chunks.length ? chunks.join("\n") : undefined;
}

const editBody = (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const path = String(args.path ?? "");
	const details = record(result?.details);
	const diff = typeof details?.diff === "string" ? details.diff : editsToDiff(args.edits);
	const diffNode = diff ? renderDiffLines(clampedText(diff)) : undefined;
	const content = withError(diffNode, result);
	if (!content) return undefined;
	return {
		label: path || undefined,
		content,
		copyText: typeof details?.patch === "string" ? details.patch : (diff ?? result?.text ?? ""),
	};
};

const readView: ToolView = {
	icon: "file", label: () => t("tool.read"), argsMeta: pathMeta,
	resultMeta: ({ text, details }, argsMeta) => {
		if (!text) return undefined;
		const truncation = record(record(details)?.truncation);
		const lines = count(truncation?.totalLines) && count(truncation?.outputLines)
			? `${truncation.outputLines} / ${truncation.totalLines}`
			: text.split("\n").length;
		return joined(argsMeta, t("tool.lines", lines));
	},
	body: readBody,
};

export const fileViews: Record<string, ToolView> = {
	read: readView,
	read_text: readView,
	write: {
		icon: "file", label: () => t("tool.write"), argsMeta: pathMeta,
		resultMeta: (result, argsMeta) => {
			const details = detailsOf(result, "write");
			return details && joined(argsMeta, formatBytes(details.bytes));
		},
		savedFile: (args) => args.path,
		body: writeBody,
	},
	edit: { icon: "compose", label: () => t("tool.edit"), argsMeta: pathMeta, savedFile: (args) => args.path, body: editBody },
	ls: {
		icon: "folder", label: () => t("tool.ls"), argsMeta: (args) => String(args.path ?? "/workspace"),
		resultMeta: (result, argsMeta) => {
			const listing = detailsOf(result, "ls");
			return listing && joined(argsMeta, t("tool.items", listing.entries.length));
		},
		body: lsBody,
	},
	fetch: {
		icon: "download", label: () => t("tool.fetch"),
		argsMeta: (args) => {
			const target = hostPathOf(args.url);
			const method = typeof args.method === "string" && args.method !== "GET" ? args.method : "";
			return method ? `${method} ${target}` : target;
		},
		resultMeta: ({ details }, argsMeta) => {
			const status = fetchStatusMeta(details);
			return status && joined(argsMeta, status);
		},
		savedFile: (args) => args.saveTo,
		body: fetchBody,
	},
};
