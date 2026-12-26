import { defineTool } from "@earendil-works/pi-durable";
import type { Dialog, InputStep, NativeUnavailable } from "../../contracts/browser.ts";
import type { Performed, Point, Spot } from "../../contracts/page.ts";
import type { Context, Schema } from "../../lib/chord.ts";
import { type Capability, permissionTool } from "../permissions.ts";
import { BrowserCall, type BrowserToolsOptions, originOf, type PageRef, prepared, reply, requirePage, siteOf } from "./call.ts";
import { type Frames, framesAt, offsetOf } from "./frames.ts";
import { ActionResult, receiptOf } from "./receipt.ts";

const STALL_MS = 10_000;
const STALLED = "The page stopped answering after the action: most likely it shows a dialog (an alert, confirm or prompt) " +
	"waiting on the user. Ask the user to answer it in the tab; until then the page may not respond to page tools.";
const UNAVAILABLE_NOTES: Partial<Record<NativeUnavailable, string>> = {
	declined: "Native input is off for this browser session: the user stopped it from the browser's debugging bar. Page events acted instead.",
	busy: "Native input cannot reach this tab while DevTools or another debugger is attached to it. Page events acted instead.",
};

type Performance = Partial<Performed> & { dialog?: Dialog | undefined; stalled?: true };

interface NativeInput {
	readonly page: PageRef;
	readonly context: Context;
	input(...steps: InputStep[]): Promise<{ dialog?: Dialog | undefined }>;
}

type Started = { done: Performed } | { points: readonly Point[]; drive(native: NativeInput): Promise<Performance> };

interface PageAction {
	readonly on?: Spot | undefined;
	readonly to?: Spot;
	readonly does?: string;
	readonly code?: string;
	readonly busyMs?: number;
	start(page: PageRef, start: { native: boolean; receiptId: string }, context: Context, tabId: number): Promise<Started>;
}

export function aimed<Aim extends { detail?: string; at?: Point; from?: Point; to?: Point }>(
	outcome: { done: Performed } | { aim: Aim }, drive: (aim: Aim, native: NativeInput) => Promise<Performance>,
): Started {
	if ("done" in outcome) return outcome;
	const { aim } = outcome;
	return {
		points: [aim.at, aim.from, aim.to].filter((point) => point !== undefined),
		drive: async (native) => ({ detail: aim.detail, ...await drive(aim, native) }),
	};
}

interface ActionTool<Args extends { tabId?: number }> {
	readonly name: string;
	readonly description: string;
	readonly parameters: Schema<Args>;
	prepare?(args: Readonly<Record<string, unknown>>): object;
	readonly safe?: true;
	readonly capability?: Capability;
	/** The action's summary when `plan` needs resources a permission gate cannot read (such as file bytes). */
	readonly permissionDoes?: (args: Args) => string;
	plan(args: Args, call: BrowserCall): PageAction | Promise<PageAction>;
}

async function perform(call: BrowserCall, page: PageRef, tabId: number, frames: Frames, action: PageAction, { native, receiptId }: { native: boolean; receiptId: string }): Promise<Performance> {
	const { context } = call;
	const begin = (native: boolean) => call.answer(tabId, STALL_MS + (action.busyMs ?? 0), native, (context) => action.start(page, { native, receiptId }, context, tabId));
	let answer = await begin(native);
	let offset: Point | undefined;
	if ("value" in answer && "drive" in answer.value) {
		offset = await offsetOf(call, tabId, frames, answer.value.points);
		if (!offset) answer = await begin(false);
	}
	if ("dialog" in answer) return { dialog: answer.dialog };
	if ("silent" in answer) return { detail: STALLED, stalled: true };
	const started = answer.value;
	if ("done" in started) return started.done;
	const { x, y } = offset!;
	return started.drive({
		page, context,
		input: (...steps) => call.browser((browser) => browser.input({ tabId, steps: steps.map((step) => ("x" in step ? { ...step, x: step.x + x, y: step.y + y } : step)) }, context)),
	});
}

export function actionTool<Args extends { tabId?: number }>(options: BrowserToolsOptions, tool: ActionTool<Args>) {
	const { name, description, parameters, prepare, safe, capability = "page:act", permissionDoes } = tool;
	const definition = defineTool({
		name, description, parameters,
		structuredOutputSchema: ActionResult,
		executionMode: "sequential",
		replay: safe ? "safe" : "unsafe",
		...(prepare ? { prepareArguments: prepared(prepare) } : {}),
		execute: async (args, api, context) => {
			const call = new BrowserCall(options, api, context);
			const action = await tool.plan(args, call);
			const { on } = action;
			const located = await call.locate(args.tabId);
			const { tab, note } = located;
			const { tabId } = tab;
			requirePage(tab);
			call.claim(tabId);
			const frames = await framesAt(call, tabId, on, action.to);
			const at = { tabId, frameId: frames[0].frameId };
			const element = on && await call.read(at, (page, context) => page.describe(on, context));
			const native = options.nativeInput();
			const attachDebuggerBeforeMeasuring = () => call.browser((browser) => browser.watch({ tabId, native }, context));
			const [tabs, { cursor, reason }] = await Promise.all([
				call.browser((browser) => browser.listTabs(context)).catch(() => undefined),
				attachDebuggerBeforeMeasuring(),
			]);
			const receiptId = crypto.randomUUID();
			await Promise.all(frames.slice(1).map(({ frameId }) =>
				call.read({ tabId, frameId }, (page, context) => page.begin({ receiptId }, context)).catch(() => undefined)));
			const { dialog, stalled, ...performed } = await call.page(at, (page) =>
				perform(call, page, tabId, frames, action, { native: native && reason === undefined, receiptId }));
			const receipt = await receiptOf(call, located, { frames, receiptId, ref: on && "ref" in on ? on.ref : undefined, tabs, cursor, dialog, stalled });
			const result: ActionResult = { ok: true, ...performed, ...(receipt ? { page: receipt.page } : {}) };
			const unavailable = reason && action.code === undefined ? UNAVAILABLE_NOTES[reason] : undefined;
			const lines = [performed.detail, ...(receipt?.lines ?? []), unavailable].filter(Boolean).join("\n");
			return {
				output: reply(note, lines || JSON.stringify(result)),
				structuredOutput: result,
				...(element ? { details: { kind: "page_action" as const, element: { role: element.role, name: element.name } } } : {}),
			};
		},
	});
	if (safe) return definition;
	return permissionTool(definition, async (args, { call }) => {
		const { tab } = await call.locate(args.tabId);
		requirePage(tab);
		call.claim(tab.tabId);
		const ref = (args as { ref?: string }).ref;
		const { on, to, does, code } = permissionDoes
			? { on: ref !== undefined ? { ref } : undefined, to: undefined, does: permissionDoes(args), code: undefined }
			: await tool.plan(args, call);
		const frames = await framesAt(call, tab.tabId, on, to);
		const at = { tabId: tab.tabId, frameId: frames[0].frameId };
		const element = on && await call.read(at, (page, c) => page.describe(on, c));
		const title = element ? `${element.name || element.role} (${element.role})` : tab.title;
		const documentActedOn = frames.length > 1 ? frames[0].url : tab.url;
		return {
			capability,
			target: does === undefined ? title : `${title}: ${does}`,
			site: siteOf(documentActedOn),
			place: originOf(documentActedOn) ?? documentActedOn,
			...(code === undefined ? {} : { code }),
		};
	});
}
