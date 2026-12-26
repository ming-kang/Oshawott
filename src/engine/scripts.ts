import { defineExtension, type Extension, hook, type HookApi, LiveDoc, NestedCallDoc, type TaskId, ToolTask } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import type { Context, Host } from "../lib/chord.ts";
import type { Principal } from "../contracts/hosts.ts";
import { clip } from "../lib/text.ts";
import { DECLINED, NOT_AFTER_DECLINE } from "./approvals.ts";
import type { Receipt } from "./browser-tools/receipt.ts";
import { renderReceipt } from "./browser-tools/render.ts";
import { TargetDoc } from "./docs.ts";
import { withBrowser } from "./remotes.ts";
import { stillOpen } from "./target.ts";

const LISTED = 5;
const MANY_TABS = 5;
const ERROR_LINE_CHARS = 200;
const CUT_OFF = new Set(["aborted", "abandoned"]);

interface ScriptCall {
	readonly name: string;
	readonly tabId: unknown;
	readonly value: { readonly page?: Receipt } | undefined;
}

/** The ended calls of the script of `task`, in the order it made them. */
const endedCalls = async (api: HookApi, task: TaskId, context: Context) =>
	((await api.snapshot(LiveDoc, api.conversationId, context))?.nestedTools ?? []).filter((slot) => slot.parentTaskId === task && slot.status === "done");

type EndedCall = Awaited<ReturnType<typeof endedCalls>>[number];

const succeeded = (api: HookApi, task: TaskId, calls: readonly EndedCall[], context: Context): Promise<ScriptCall[]> =>
	Promise.all(calls.filter(({ summary }) => summary?.isError === false).map(async ({ name, callId, arguments: { tabId } }) => {
		const key = callId.slice(callId.lastIndexOf("/") + 1);
		const value = (await api.snapshot(NestedCallDoc, task, key, context))?.result?.structuredOutput;
		return { name, tabId, value: value as ScriptCall["value"] };
	}));

const capped = <T>(items: readonly T[]): T[] => items.slice(0, LISTED);

/** What the script's actions brought about and none of its later calls dealt with, in the words of an action's receipt. */
function leftBehind(calls: readonly ScriptCall[]): string[] {
	const named = new Set(calls.map(({ tabId }) => tabId));
	const tabs = new Map<number, NonNullable<Receipt["newTabs"]>[number]>();
	const downloads: NonNullable<Receipt["downloads"]> = [];
	let dialog: Receipt["dialog"];
	let fileChooser = false;
	for (const { name, value } of calls) {
		if (name === "page_dialog") dialog = undefined;
		if (name === "page_upload") fileChooser = false;
		const page = value?.page;
		if (!page) continue;
		for (const tab of page.newTabs ?? []) if (!named.has(tab.tabId)) tabs.set(tab.tabId, tab);
		downloads.push(...page.downloads ?? []);
		dialog = page.dialog ?? dialog;
		fileChooser ||= page.fileChooser === true;
	}
	const newTabs = [...tabs.values()];
	const lines = renderReceipt({
		url: "", title: "", navigated: false, newTabs: capped(newTabs), downloads: capped(downloads), fileChooser, ...(dialog ? { dialog } : {}),
	}, "");
	const more = [[newTabs.length, "tabs opened"], [downloads.length, "downloads started"]] as const;
	return [...lines, ...more.flatMap(([count, what]) => count > LISTED ? [`…and ${count - LISTED} more ${what}.`] : [])];
}

async function manyTabs(host: Host<Principal>, api: HookApi, context: Context): Promise<string[]> {
	const target = await api.snapshot(TargetDoc, api.conversationId, context);
	if (!target || target.opened.length < MANY_TABS) return [];
	const [session, tabs] = await withBrowser(host, context, (browser) => Promise.all([browser.session(context), browser.listTabs(context)]));
	const open = stillOpen(target, tabs, session).length;
	return open < MANY_TABS ? [] : [`${open} tabs this chat opened are still open: go on in one with tab_navigate, or close those no longer needed.`];
}

function failedInside(ended: readonly EndedCall[]): string | undefined {
	const groups = new Map<string, { name: string; message: string; count: number }>();
	for (const { name, summary } of ended) {
		const error = summary?.isError === true ? summary.error : undefined;
		// A refusal and the calls it blocks are already reported by the approval hook.
		if (!error || error.includes(DECLINED) || error.includes(NOT_AFTER_DECLINE)) continue;
		const message = clip(error.split("\n")[0] || error, ERROR_LINE_CHARS);
		const key = JSON.stringify([name, message]);
		const group = groups.get(key);
		if (group) group.count++;
		else groups.set(key, { name, message, count: 1 });
	}
	if (!groups.size) return undefined;
	const entries = [...groups.values()];
	const lines = entries.slice(0, LISTED).map(({ name, message, count }) => `- ${name}${count > 1 ? ` × ${count}` : ""}: ${message}`);
	if (entries.length > LISTED) lines.push(`…and ${entries.length - LISTED} more distinct failures.`);
	return `Nested tool calls that failed inside the script:\n${lines.join("\n")}`;
}

/** Tells the model what a script's own result leaves out: browser state it left behind, and nested calls that failed inside it. */
export function scriptsExtension(host: Host<Principal>): Extension {
	return defineExtension({
		name: "oshawott.scripts",
		hooks: [hook(ToolTask, {
			afterTool: async (call, result, api, context) => {
				if (call.name !== CODEMODE_TOOL_NAME || result.diagnostics?.some(({ code }) => code !== undefined && CUT_OFF.has(code))) return undefined;
				const ended = await endedCalls(api, api.taskId, context);
				const calls = await succeeded(api, api.taskId, ended, context);
				const openedTabs = calls.some(({ name, value }) => name === "tab_open" || value?.page?.newTabs?.length);
				const left = [...leftBehind(calls), ...(openedTabs ? await manyTabs(host, api, context).catch(() => []) : [])];
				// An uncaught failure already names its call; a script that caught its failures gets no other notice of them.
				const failed = result.isError ? undefined : failedInside(ended);
				const parts = [...(left.length ? [`After the script, in the browser:\n${left.join("\n")}`] : []), ...(failed ? [failed] : [])];
				if (!parts.length) return undefined;
				return { ...result, output: [...(result.output ?? []), { type: "text", text: `\n\n${parts.join("\n\n")}` }] };
			},
		})],
	});
}
