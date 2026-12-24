import { prettyJsonValue } from "./json.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { ToolDiagnostic } from "@earendil-works/pi-durable";
import { TOOL_PREVIEW_CHARS } from "../contracts/tool-details.ts";
import { t } from "./i18n/index.ts";
import { codeBlock } from "./tool-highlight.ts";
import { parseCodemodeResult } from "./tool-views/codemode.ts";
import { toolLook, toolViewFor } from "./tool-views/index.ts";
import { clampedText, savedFilePath, stacked, type ToolResult } from "./tool-views/view.ts";
import { copyButton, h, icon } from "./ui.ts";

type ToolStatus = "pending" | "running" | "done" | "error" | "stopped" | "streaming";

export class ToolCard {
	readonly element: HTMLDetailsElement;
	readonly #name: string;
	readonly #meta: HTMLElement;
	readonly #state: HTMLElement;
	readonly #body: HTMLElement;
	readonly #summary: HTMLElement;
	#args: Record<string, unknown>;
	#initialMeta: string;
	#argsSignature = "";
	#outputText: string | undefined;
	#result: ToolResult | undefined;
	#raw = false;
	#errorLine: HTMLElement | undefined;
	#status: ToolStatus = "pending";
	#dirty = true;

	constructor(name: string, args: Record<string, unknown>) {
		this.#name = name;
		this.#args = args;
		const { icon: iconName, label, meta } = toolLook(name, args);
		this.#initialMeta = meta ?? "";
		this.#meta = h("span", { class: "tool-meta" }, this.#initialMeta);
		this.#state = h("span", { class: "tool-state", role: "status" });
		this.#body = h("div", { class: "tool-body" });
		this.#summary = h("summary", null,
			h("span", { class: "tool-icon" }, icon(iconName, 14)),
			h("span", { class: "tool-label" }, label),
			this.#meta,
			this.#state,
			h("span", { class: "tool-chevron" }, icon("chevron", 12)),
		);
		this.element = h("details", { class: "tool", "data-tool": name }, this.#summary, this.#body);
		this.element.addEventListener("toggle", () => {
			if (this.element.open && this.#dirty) this.#renderPanel();
		});
		this.setArguments(args);
		this.setStatus("pending");
	}

	get settled() {
		return this.#status === "done" || this.#status === "error";
	}

	setArguments(args: Record<string, unknown>) {
		this.#args = args;
		const meta = toolLook(this.#name, args).meta ?? "";
		if (this.#initialMeta !== meta) {
			this.#initialMeta = meta;
			if (!this.settled) this.#meta.textContent = meta;
		}
		const signature = JSON.stringify(args);
		if (signature === this.#argsSignature) return;
		this.#argsSignature = signature;
		if (!this.#result) this.#renderPanel();
	}

	setStatus(status: ToolStatus) {
		if (this.settled && status !== "done" && status !== "error") return;
		if (this.#status === status && this.#state.childNodes.length) return;
		this.#status = status;
		this.element.dataset.status = status;
		const title = {
			pending: t("tool.pending"), streaming: t("tool.pending"), running: t("tool.running"), stopped: t("tool.stopped"),
			done: t("tool.done"), error: t("tool.error"),
		}[status];
		this.#state.title = title;
		if (status === "stopped") return this.#state.replaceChildren(title);
		const spoken = h("span", { class: "sr-only" }, title);
		if (status === "done") return this.#state.replaceChildren(spoken);
		this.#state.replaceChildren(status === "error" ? icon("alert", 13) : h("span", { class: "spinner", "aria-hidden": "true" }), spoken);
	}

	setOutput(output: string | undefined) {
		if (this.settled || output === this.#outputText) return;
		this.#outputText = output;
		this.#renderPanel();
	}

	setResult(text: string, isError: boolean, details?: unknown, diagnostics: readonly ToolDiagnostic[] = [], images: readonly ImageContent[] = []) {
		this.#outputText = undefined;
		this.#errorLine?.remove();
		this.#errorLine = undefined;
		this.#result = { text, isError, details, diagnostics, images };
		this.#raw = false;
		const view = toolViewFor(this.#name);
		this.#renderPanel();
		if (isError) {
			const codemode = this.#name === "codemode" ? parseCodemodeResult(text) : undefined;
			const sourceText = codemode && !codemode.ok && codemode.output.trim() ? codemode.output : text;
			const [first = "", second = ""] = (diagnostics.find((diagnostic) => diagnostic.severity === "error")?.message ?? sourceText).split("\n")
					.map((part) => part.trim())
					.filter((part) => part && !/^<\/?harness>$/.test(part) && !/^Script error:?$/i.test(part))
					.map((part) => part.replace(/^\[(?:error|warning)\]\s*/i, ""))
					.filter(Boolean);
			const line = first.endsWith(":") ? `${first} ${second.replace(/^- /, "")}`.trim() : first;
			if (line) {
				this.#errorLine = h("div", { class: "tool-error" }, line);
				this.#summary.append(this.#errorLine);
			}
		}
		const meta = isError ? undefined : view?.resultMeta?.(this.#result, this.#initialMeta);
		this.#meta.textContent = meta ?? this.#initialMeta;
		this.setStatus(isError ? "error" : "done");
	}

	#rawContent(): Node {
		const blocks: Node[] = [];
		const code = this.#name === "codemode" && typeof this.#args.code === "string" ? this.#args.code : undefined;
		if (Object.keys(this.#args).length || !(this.#result || this.#outputText)) {
			blocks.push(codeBlock(clampedText(code ?? prettyJsonValue(this.#args)), code ? "javascript" : "json", "tool-code"));
		}
		if (this.#result) {
			const { text, isError } = this.#result;
			const shown = prettyJsonValue(text);
			blocks.push(codeBlock(clampedText(shown), !isError && shown !== text ? "json" : undefined, isError ? "tool-raw-pre error" : "tool-raw-pre"));
		} else if (this.#outputText) blocks.push(this.#outputTail(this.#outputText));
		return stacked(...blocks);
	}

	#outputTail(output: string) {
		return h("pre", { class: "tool-raw-pre" }, output.slice(-TOOL_PREVIEW_CHARS));
	}

	#renderPanel() {
		if (!this.element.open) {
			this.#dirty = true;
			return;
		}
		this.#dirty = false;
		const view = toolViewFor(this.#name);
		const rich = view?.body?.(this.#args, this.#result);
		const shown = this.#raw ? undefined : rich;
		const content = !shown ? this.#rawContent()
			: !this.#result && this.#outputText ? stacked(shown.content, this.#outputTail(this.#outputText)) : shown.content;
		const copySource = () => shown?.copyText ?? this.#result?.text ?? this.#outputText ?? prettyJsonValue(this.#args);
		const actions: Node[] = [];
		const file = this.#result && !this.#result.isError ? savedFilePath(view?.savedFile?.(this.#args)) : undefined;
		if (file) actions.push(h("span", { class: "tool-file", "data-file": file },
			...([["open", "eye", "workspace.preview"], ["download", "download", "workspace.download"]] as const).map(([action, name, key]) =>
				h("button", { class: "icon-btn small", type: "button", "data-file-action": action, title: t(key), "aria-label": `${t(key)}: ${file}` }, icon(name, 14))),
		));
		if (rich) {
			const toggle = h("button", { class: "tool-toggle", type: "button", "aria-pressed": String(this.#raw) }, t("tool.raw"));
			toggle.addEventListener("click", () => {
				this.#raw = !this.#raw;
				this.#renderPanel();
			});
			actions.push(toggle);
		}
		actions.push(copyButton(copySource, t("copy")));
		this.#body.replaceChildren(h("div", { class: "tool-panel-actions" }, ...actions), h("div", { class: "tool-panel-content" }, content));
	}
}
