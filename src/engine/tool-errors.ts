import type { JsonValue } from "@earendil-works/chord/json";
import { AgentDoc, defineDoc, defineExtension, type Extension, hook, type ToolHooks, ToolTask } from "@earendil-works/pi-durable";
import type { ToolError, ToolErrorReport } from "../contracts/tool-errors.ts";
import { clip } from "../lib/text.ts";
import { DECLINED } from "./approvals.ts";

const KEPT = 200;
const MESSAGE_CHARS = 600;
const VALUE_CHARS = 200;
const ENTRIES = 30;
const DEPTH = 4;

export const ToolErrorsDoc = defineDoc<{ total: number; errors: ToolError[] }>({
	kind: "oshawott.tool-errors",
	version: 1,
	scope: "session",
	initial: () => ({ total: 0, errors: [] }),
	checkpointWhen: () => true,
});

/** Arguments that say which element or how, in the model's words: an error is hard to understand without them. */
const PLAIN = new Set(["at", "ref", "from", "to", "selector", "fields", "method", "history", "button", "include"]);
/** Arguments that may hold what the user told or typed, also as a number. */
const PRIVATE = new Set(["text", "option", "value", "key", "body", "headers", "content"]);
/** A stop, and calls skipped because of an earlier failure, say nothing about a tool. */
const NOT_ERRORS = new Set(["aborted", "abandoned", "blocked"]);

const withoutQuotes = (text: string) => text.replace(/"[^"\n]*"/g, '"…"');
const originsOnly = (text: string) => text.replace(/\b(https?:\/\/)(?:[^\s/?#"'@]*@)?([^\s/?#"')]+)[^\s"')]*/g, "$1$2").replace(/\bfile:\/\/[^\s"')]+/g, "file://…");

function shapeOf(name: string, value: unknown, depth = 0): JsonValue {
	if (typeof value === "string") return PLAIN.has(name) ? clip(originsOnly(withoutQuotes(value)), VALUE_CHARS) : `string(${value.length})`;
	if (value === null) return null;
	if (typeof value !== "object") return PRIVATE.has(name) ? typeof value : value as JsonValue;
	if (depth >= DEPTH) return Array.isArray(value) ? "array" : "object";
	if (Array.isArray(value)) return value.slice(0, ENTRIES).map((each) => shapeOf(name, each, depth + 1));
	return Object.fromEntries(Object.entries(value).slice(0, ENTRIES)
		.map(([key, each]) => [clip(key, VALUE_CHARS), shapeOf(depth === 0 && name === "" ? key : name, each, depth + 1)]));
}

function textsIn(name: string, value: unknown): string[] {
	if (typeof value === "string") return PLAIN.has(name) || value.length < 3 ? [] : [value];
	if (value === null || typeof value !== "object") return [];
	return Object.entries(value).flatMap(([key, each]) => textsIn(name || key, each));
}

function messageOf(message: string, args: unknown): string {
	let text = message.split("\n\nReceived arguments:")[0]!.replace(/\bOptions: .*/s, "Options: …");
	for (const given of textsIn("", args).sort((a, b) => b.length - a.length)) if (!/^https?:/i.test(given)) text = text.replaceAll(given, "…");
	return clip(originsOnly(withoutQuotes(text)), MESSAGE_CHARS);
}

function failureOf(result: Parameters<ToolHooks["afterTool"]>[1]): { code: string; message: string } {
	const diagnostic = result.diagnostics?.findLast(({ severity }) => severity === "error");
	if (diagnostic) return { code: diagnostic.code ?? "tool_error", message: diagnostic.message };
	const text = (result.output ?? []).flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
	// What the script printed before it failed is content, not the error.
	const start = text.lastIndexOf("Script error:\n");
	return start < 0 ? { code: "tool_error", message: "" } : { code: "script_error", message: text.slice(start + "Script error:\n".length) };
}

/** Notes each failed tool call through `record`, which the call does not wait for. */
export function toolErrorsExtension(record: (error: ToolError) => void): Extension {
	return defineExtension({
		name: "oshawott.tool-errors",
		hooks: [hook(ToolTask, {
			afterTool: async (call, result, api, context) => {
				if (!result.isError) return undefined;
				const { code, message } = failureOf(result);
				if (NOT_ERRORS.has(code) || message.includes(DECLINED)) return undefined;
				const model = (await api.snapshot(AgentDoc, api.conversationId, context).catch(() => undefined))?.model;
				record({
					at: api.now(), tool: call.name, code, message: messageOf(message, call.arguments),
					...(call.parent ? { script: true } : {}),
					...(model ? { model: `${model.provider}/${model.modelId}` } : {}),
					arguments: shapeOf("", call.arguments) as ToolError["arguments"],
				});
				return undefined;
			},
		})],
	});
}

export function noteToolError(doc: { total: number; errors: ToolError[] }, error: ToolError) {
	doc.total++;
	doc.errors = [...doc.errors.slice(1 - KEPT), error];
}

export function toolErrorReport({ total, errors }: { total: number; errors: readonly ToolError[] }): ToolErrorReport {
	const groups = new Map<string, ToolErrorReport["summary"][number]>();
	for (const { tool, code, message, at } of errors) {
		const alike = message.replace(/\b[a-z]{1,3}\d+\b/g, "<ref>").replace(/\d+/g, "#");
		const id = JSON.stringify([tool, code, alike]);
		const group = groups.get(id);
		if (group) {
			group.count++;
			group.last = Math.max(group.last, at);
		} else groups.set(id, { tool, code, message: alike, count: 1, last: at });
	}
	return { total, summary: [...groups.values()].sort((a, b) => b.count - a.count), errors: [...errors] };
}
