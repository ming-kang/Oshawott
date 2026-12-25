import { defineExtension, type Extension, hook, type HookApi, LiveDoc, NestedCallDoc, type TaskId, ToolTask } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import type { Context, Host } from "../lib/chord.ts";
import type { Principal } from "../contracts/hosts.ts";
import { DECLINED, withdrawApproval } from "./approvals.ts";
import type { Receipt } from "./browser-tools/receipt.ts";
import { renderReceipt } from "./browser-tools/render.ts";
import { TargetDoc } from "./docs.ts";
import { withBrowser } from "./remotes.ts";

const LISTED = 5;
const MANY_TABS = 5;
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

const wasDeclined = ({ summary }: EndedCall) => summary?.isError === true && summary.error?.includes(DECLINED) === true;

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
	const opened = (await api.snapshot(TargetDoc, api.conversationId, context))?.opened ?? [];
	if (opened.length < MANY_TABS) return [];
	const [session, tabs] = await withBrowser(host, context, (browser) => Promise.all([browser.session(context), browser.listTabs(context)]));
	const ours = new Set(opened.filter((tab) => tab.session === session).map(({ tabId }) => tabId));
	const open = tabs.filter(({ tabId }) => ours.has(tabId)).length;
	return open < MANY_TABS ? [] : [`${open} tabs this chat opened are still open: go on in one with tab_navigate, or close those no longer needed.`];
}

/** Tells the model what a script leaves out of its result, and ends a script's actions once the user declines one. */
export function scriptsExtension(host: Host<Principal>): Extension {
	return defineExtension({
		name: "oshawott.scripts",
		hooks: [hook(ToolTask, {
			beforeTool: async (call, api, context) => {
				if (!call.parent) return undefined;
				const tool = (await api.agent(context)).callable.find(({ name }) => name === call.name);
				if (tool?.cancel !== withdrawApproval) return undefined;
				return (await endedCalls(api, call.parent.taskId, context)).some(wasDeclined) ? { block: "Not run: the user declined an earlier action of this script." } : undefined;
			},
			afterTool: async (call, result, api, context) => {
				if (call.name !== CODEMODE_TOOL_NAME || result.diagnostics?.some(({ code }) => code !== undefined && CUT_OFF.has(code))) return undefined;
				const ended = await endedCalls(api, api.taskId, context);
				const calls = await succeeded(api, api.taskId, ended, context);
				const openedTabs = calls.some(({ name, value }) => name === "tab_open" || value?.page?.newTabs?.length);
				const left = [...leftBehind(calls), ...(openedTabs ? await manyTabs(host, api, context).catch(() => []) : [])];
				const output = result.output ?? [];
				const told = output.some((part) => part.type === "text" && part.text.includes(DECLINED));
				const notes = [
					...(left.length ? [`After the script, in the browser:\n${left.join("\n")}`] : []),
					...(!told && ended.some(wasDeclined) ? [DECLINED] : []),
				];
				return notes.length ? { ...result, output: [...output, { type: "text", text: `\n\n${notes.join("\n\n")}` }] } : undefined;
			},
		})],
	});
}
