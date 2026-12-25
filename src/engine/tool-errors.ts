import type { JsonValue } from "@earendil-works/chord/json";
import { AgentDoc, defineDoc, defineExtension, type Extension, hook, type TaskId, ToolTask, type ToolHooks, type Tx } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import type { ToolError, ToolErrorKind, ToolErrorReport } from "../contracts/tool-errors.ts";
import type { Context } from "../lib/chord.ts";
import { clip } from "../lib/text.ts";
import { DECLINED } from "./approvals.ts";

const KEPT = 200;
const MESSAGE_CHARS = 600;
const VALUE_CHARS = 200;
const SNIPPET_CHARS = 200;
const SCRIPT_ERROR_AFTER_OUTPUT = "Script error:\n";

type StoredError = ToolError & { conversationId: number; parentTaskId?: TaskId };

export const ToolErrorsDoc = defineDoc<{ total: number; errors: StoredError[] }>({
	kind: "oshawott.tool-errors",
	version: 2,
	scope: "session",
	initial: () => ({ total: 0, errors: [] }),
	migrate: (value) => {
		const old = value as { total?: number; errors?: (StoredError & { kind?: ToolErrorKind })[] };
		const errors = (old.errors ?? []).map((error) => ({ ...error, kind: error.kind ?? kindOf(error.code, error.message) }));
		return { total: old.total ?? errors.length, errors };
	},
	checkpointWhen: () => true,
});

/** Arguments whose string values describe structure/targets rather than user-typed or page text. */
const SAFE_STRING_ARGS = new Set(["at", "ref", "from", "to", "selector", "method", "history", "button"]);
const NOT_THE_TOOLS_FAULT = new Set(["aborted", "abandoned", "blocked"]);
const SAFE_FIELD_KEY = /^[a-zA-Z0-9_]{1,32}$/;

const withoutQuotes = (text: string) =>
	text.replace(/"[^"\n]*"/g, '"…"').replace(/'[^'\n]{1,160}'/g, "'…'").replace(/“[^”\n]*”/g, "“…”");
const originsOnly = (text: string) => text.replace(/\b(https?:\/\/)(?:[^\s/?#"'@]*@)?([^\s/?#"')]+)[^\s"')]*/g, "$1$2").replace(/\bfile:\/\/[^\s"')]+/g, "file://…");

function cleanText(text: string, scrubStrings: readonly string[]): string {
	let out = text.split("\n\nReceived arguments:")[0]!.replace(/\bOptions: .*/s, "Options: …");
	for (const given of scrubStrings) out = out.split(given).join("…");
	return withoutQuotes(originsOnly(out));
}

/** Input strings that must never appear verbatim in an exported message or snippet. */
function secretStrings(key: string, value: unknown, into: string[] = []): string[] {
	if (typeof value === "string") {
		if (!SAFE_STRING_ARGS.has(key) && value.length >= 3 && !/^https?:/i.test(value)) into.push(value);
	} else if (value !== null && typeof value === "object") {
		if (Array.isArray(value)) for (const each of value) secretStrings(key, each, into);
		else for (const [childKey, each] of Object.entries(value)) secretStrings(childKey, each, into);
	}
	return into.sort((a, b) => b.length - a.length);
}

const kindOf = (code: string, message: string): ToolErrorKind =>
	code === "tool_error" && message.startsWith("No element matches ") ? "expected" : "unexpected";

function cleanUrl(value: string): string {
	const url = URL.parse(value);
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return "non-http-url";
	const ext = /\.[a-z0-9]{1,6}$/i.exec(url.pathname)?.[0] ?? "";
	return `${url.origin}${ext ? `/…${ext}` : ""}`;
}

/** Keeps diagnostic structure (targets, options, sizes of omitted text) without leaking typed or page text. */
function argumentsOf(args: Record<string, unknown>): { kept: ToolError["arguments"]; sizes?: Record<string, number> } {
	const kept: Record<string, JsonValue> = {};
	const sizes: Record<string, number> = {};
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === "number" || typeof value === "boolean") kept[key] = value;
		else if (typeof value === "string") {
			if (SAFE_STRING_ARGS.has(key)) kept[key] = clip(cleanText(value, []), VALUE_CHARS);
			else if (key === "url") kept.url = cleanUrl(value);
			else sizes[key] = value.length;
		} else if (key === "include" && Array.isArray(value)) {
			kept.include = value.filter((each): each is string => typeof each === "string" && SAFE_FIELD_KEY.test(each)).slice(0, 20);
		} else if (key === "fields" && value !== null && typeof value === "object" && !Array.isArray(value)) {
			kept.fields = Object.keys(value).filter((name) => SAFE_FIELD_KEY.test(name)).slice(0, 30);
		}
	}
	return Object.keys(sizes).length > 0 ? { kept, sizes } : { kept };
}

function failureOf(result: Parameters<ToolHooks["afterTool"]>[1]): { code: string; message: string; output?: string; exitCode?: number } {
	const diagnostic = result.diagnostics?.findLast(({ severity }) => severity === "error");
	const structured = result.structuredOutput !== null && typeof result.structuredOutput === "object" ? result.structuredOutput as { output?: unknown; exitCode?: unknown } : undefined;
	const extra = {
		...(typeof structured?.output === "string" ? { output: structured.output } : {}),
		...(typeof structured?.exitCode === "number" ? { exitCode: structured.exitCode } : {}),
	};
	if (diagnostic) return { code: diagnostic.code ?? "tool_error", message: diagnostic.message, ...extra };
	const text = (result.output ?? []).flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
	const start = text.lastIndexOf(SCRIPT_ERROR_AFTER_OUTPUT);
	return start < 0
		? { code: "tool_error", message: text, ...extra }
		: { code: "script_error", message: text.slice(start + SCRIPT_ERROR_AFTER_OUTPUT.length), ...extra };
}

/** The script's own source line windowed around the stack column, never a parsed data line (`<input>`). */
function scriptLocation(scriptError: string, scrub: readonly string[], code: string | undefined): { line?: number; snippet?: string } {
	const match = /codemode\.js:(\d+):(\d+)/.exec(scriptError);
	if (!match) return {};
	const line = Number(match[1]);
	const lineText = code?.split(/\r?\n/)[line - 1];
	if (lineText === undefined || lineText.trim() === "") return { line };
	const start = Math.max(0, Number(match[2]) - 61);
	const cleaned = cleanText(lineText.slice(start, start + 260).trim(), scrub).replace(/\s+/g, " ");
	return { line, snippet: clip(`${start > 0 ? "…" : ""}${cleaned}`, SNIPPET_CHARS) };
}

export interface ToolErrorsOptions {
	readonly commit: <T>(change: (tx: Tx) => T | Promise<T>, context: Context) => Promise<T>;
}

/** Records tool failures once, with enough redacted context to diagnose tool friction later. */
export function toolErrorsExtension(options: ToolErrorsOptions): Extension {
	return defineExtension({
		name: "oshawott.tool-errors",
		hooks: [hook(ToolTask, {
			afterTool: async (call, result, api, context) => {
				if (!result.isError) return undefined;
				const failure = failureOf(result);
				if (NOT_THE_TOOLS_FAULT.has(failure.code) || failure.message.includes(DECLINED)) return undefined;
				const rawArgs = (call.arguments ?? {}) as Record<string, unknown>;
				const scrub = secretStrings("", rawArgs);
				const { kept: keptArguments, sizes } = argumentsOf(rawArgs);
				const model = (await api.snapshot(AgentDoc, api.conversationId, context).catch(() => undefined))?.model;
				const modelLabel = model ? `${model.provider}/${model.modelId}` : undefined;

				await options.commit(async (tx) => {
					const doc = await tx.doc(ToolErrorsDoc);
					if (call.name === CODEMODE_TOOL_NAME && failure.code === "script_error") {
						// A tool failure that escaped the script is already recorded; mark it instead of duplicating.
						const headLine = cleanText(failure.message.split("\n")[0] ?? "", scrub).replace(/^\w*Error:\s*/, "");
						const innerIdx = doc.errors.findLastIndex((item) => item.parentTaskId === api.taskId
							&& item.message.split("\n")[0]!.length >= 8 && headLine.includes(item.message.split("\n")[0]!.slice(0, 80)));
						if (innerIdx !== -1) {
							doc.errors = doc.errors.map((item, index) => index === innerIdx ? { ...item, scriptAborted: true as const } : item);
							return;
						}
					}
					const message = clip(cleanText(failure.message, scrub), MESSAGE_CHARS) || "Tool failed.";
					const isScriptError = call.name === CODEMODE_TOOL_NAME && failure.code === "script_error";
					const scriptCode = typeof rawArgs.code === "string" ? rawArgs.code : undefined;
					const loc = isScriptError && scriptCode !== undefined ? scriptLocation(failure.message, scrub.filter((s) => s !== scriptCode), scriptCode) : {};
					const tail = !isScriptError && failure.output !== undefined ? cleanText(failure.output.slice(-1500), scrub).replace(/\s+/g, " ").slice(-SNIPPET_CHARS) : "";
					const snippet = loc.snippet ?? (tail || undefined);
					const entry: StoredError = {
						at: api.now(), tool: call.name, code: failure.code, kind: kindOf(failure.code, failure.message), message,
						...(call.parent ? { script: true, parentTaskId: call.parent.taskId } : {}), conversationId: api.conversationId,
						...(failure.exitCode === undefined ? {} : { exitCode: failure.exitCode }),
						...(loc.line === undefined ? {} : { line: loc.line }),
						...(snippet ? { snippet } : {}),
						...(modelLabel ? { model: modelLabel } : {}),
						...(sizes ? { sizes } : {}), arguments: keptArguments,
					};
					doc.total++;
					doc.errors = [...doc.errors.slice(1 - KEPT), entry];
				}, context);
				return undefined;
			},
		})],
	});
}

export function toolErrorReport({ total, errors }: { total: number; errors: readonly StoredError[] }): ToolErrorReport {
	const ordered = [...errors].sort((a, b) => a.at - b.at);
	const chatLabels = new Map<number, string>();
	const publicErrors: ToolError[] = ordered.map((stored) => {
		const { conversationId, parentTaskId: _parent, ...rest } = stored;
		let label = chatLabels.get(conversationId);
		if (label === undefined) { label = `c${chatLabels.size + 1}`; chatLabels.set(conversationId, label); }
		return { ...rest, chat: label };
	});
	const groups = new Map<string, ToolErrorReport["summary"][number] & { chatsSet: Set<string> }>();
	for (const error of publicErrors) {
		let signature = error.message.split("\n")[0]!;
		for (const key of ["ref", "at"] as const) {
			const ref = error.arguments[key];
			if (typeof ref === "string" && /^[a-z]+\d+$/.test(ref)) signature = signature.split(ref).join("<ref>");
		}
		const key = JSON.stringify([error.tool, error.code, error.kind, error.exitCode ?? null, signature]);
		const group = groups.get(key);
		if (group) {
			group.count++;
			group.last = Math.max(group.last, error.at);
			group.first = Math.min(group.first, error.at);
			group.chatsSet.add(error.chat!);
		} else groups.set(key, {
			key, tool: error.tool, code: error.code, kind: error.kind, message: signature,
			count: 1, first: error.at, last: error.at, chats: 1, chatsSet: new Set([error.chat!]),
			...(error.exitCode === undefined ? {} : { exitCode: error.exitCode }),
		});
	}
	const summary = [...groups.values()].map(({ chatsSet, ...group }) => ({ ...group, chats: chatsSet.size }))
		.sort((a, b) => Number(a.kind === "expected") - Number(b.kind === "expected") || b.count - a.count || b.last - a.last);
	return { total, summary, errors: publicErrors };
}
