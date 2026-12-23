import { clip } from "../../lib/text.ts";
import { t } from "../i18n/index.ts";
import { codeBlock } from "../tool-highlight.ts";
import { h } from "../ui.ts";
import { clampedText, stacked, type ToolResult, type ToolView } from "./view.ts";

const commandOf = (command: unknown) => (typeof command === "string" ? command.trim() : "");
const printed = ({ text }: ToolResult) => text.replace(/\n*<harness>\n[\s\S]*?\n<\/harness>\s*$/, "").trimEnd();

export const bashView: ToolView = {
	icon: "terminal",
	label: () => t("tool.bash"),
	argsMeta: ({ command }) => clip(commandOf(command).split("\n", 1)[0]!, 60) || undefined,
	body: ({ command }, result) => {
		const source = commandOf(command);
		if (!source) return undefined;
		const code = codeBlock(clampedText(source), "bash", "tool-code");
		if (!result) return { content: code, copyText: source };
		const output = printed(result);
		const notes = (result.diagnostics ?? []).filter(({ severity }) => severity !== "error").map(({ message }) => message);
		return {
			content: stacked(code,
				...(output ? [h("pre", { class: result.isError ? "tool-raw-pre error" : "tool-raw-pre" }, clampedText(output))] : []),
				...(notes.length ? [h("div", { class: "tv-footer-note" }, notes.join(" · "))] : [])),
			copyText: output || source,
		};
	},
};
