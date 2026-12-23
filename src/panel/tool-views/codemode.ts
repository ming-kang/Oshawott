import { t } from "../i18n/index.ts";
import { prettyJson } from "../json.ts";
import { codeBlock } from "../tool-highlight.ts";
import { h } from "../ui.ts";
import { clampedText, type ToolArgs, type ToolBodyView, type ToolResult, type ToolView } from "./view.ts";

/** The `codemode` result header from Durable's `formatResult`. */
export function parseCodemodeResult(text: string): { ok: boolean; output: string } | undefined {
	const match = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n?([\s\S]*)$/.exec(text);
	return match ? { ok: match[1] === "completed", output: match[2]! } : undefined;
}

const codemodeBody = (args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const code = typeof args.code === "string" ? args.code : undefined;
	const parsed = result ? parseCodemodeResult(result.text) : undefined;
	const blocks: Node[] = [];
	if (code) blocks.push(codeBlock(clampedText(code), "javascript", "tool-code"));
	if (parsed) {
		const output = parsed.output.trim();
		const json = output ? prettyJson(output) : undefined;
		if (output || !parsed.ok) {
			if (blocks.length) blocks.push(h("div", { class: "tool-divider" }));
			blocks.push(h("div", { class: "tool-view" },
				parsed.ok ? null : h("div", { class: "tv-head" }, h("span", { class: "tv-chip", "data-tone": "danger" }, t("tool.error"))),
				output ? (json !== undefined
					? codeBlock(clampedText(json), "json", "tool-code")
					: h("pre", { class: parsed.ok ? "tv-preview" : "tv-preview error" }, clampedText(output))) : null,
			));
		}
	} else if (result) {
		if (blocks.length) blocks.push(h("div", { class: "tool-divider" }));
		blocks.push(h("pre", { class: result.isError ? "tool-raw-pre error" : "tool-raw-pre" }, clampedText(result.text)));
	}
	if (!blocks.length) return undefined;
	return {
		label: code ? "JavaScript" : undefined,
		content: h("div", { class: "tv-stack" }, ...blocks),
		copyText: parsed?.output.trim() || result?.text || code || "",
	};
};

export const codemodeView: ToolView = { icon: "code", label: () => t("tool.code"), body: codemodeBody };
