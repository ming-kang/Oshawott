import { t } from "../i18n/index.ts";
import { prettyJson } from "../json.ts";
import { codeBlock } from "../tool-highlight.ts";
import { h } from "../ui.ts";
import { clampedText, pictures, stacked, type ToolArgs, type ToolBodyView, type ToolResult, type ToolView } from "./view.ts";

/** The `codemode` result header Durable's output formatter writes. */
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
		if (output) {
			blocks.push(json !== undefined
				? codeBlock(clampedText(json), "json", "tool-code")
				: h("pre", { class: parsed.ok ? "tool-raw-pre" : "tool-raw-pre error" }, clampedText(output)));
		}
	} else if (result) {
		blocks.push(h("pre", { class: result.isError ? "tool-raw-pre error" : "tool-raw-pre" }, clampedText(result.text)));
	}
	blocks.push(...pictures(result));
	if (!blocks.length) return undefined;
	return {
		content: stacked(...blocks),
		copyText: parsed?.output.trim() || result?.text || code || "",
	};
};

export const codemodeView: ToolView = { icon: "code", label: () => t("tool.code"), body: codemodeBody };
