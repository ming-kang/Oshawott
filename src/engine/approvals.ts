import {
	type ConversationId, defineDoc, defineExtension, defineSignal, type Extension, type Harness, type HookApi, hook, LiveDoc,
	type TaskId, ToolTask, type Tx,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { bool, obj } from "@earendil-works/pi-schema";
import type { ApprovalDecision, ApprovalView } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";
import { BrowserCall, type BrowserCallApi, type BrowserToolsOptions } from "./browser-tools/call.ts";
import { permissionRuleOf, type PermissionEnv, type PermissionRule, type PermissionSpec, policyAction } from "./permissions.ts";

export const DECLINED = "The user declined this action. Do not retry it or reach the same result another way; ask what they want instead.";
const MOVED = "Nothing was done: the tab went to another site while the user was being asked. Look at the page as it is now before you go on.";
export const NOT_AFTER_DECLINE = "Not run: the user declined an earlier action of this script.";
const ANSWER = "answer";
const PLACE_MEMO = "oshawott.approvalPlace";
const CUT_OFF = new Set(["aborted", "abandoned"]);

const Answer = defineSignal({ name: "oshawott.approval", version: 1, schema: obj({ allow: bool() }) });

type ApprovalItem = ApprovalView & { taskId: TaskId; place?: string };

export const ApprovalsDoc = defineDoc<{ items: ApprovalItem[] }>({
	kind: "oshawott.approvals",
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	migrate: (value) => {
		const old = value as { items?: (ApprovalItem & { origin?: string })[] };
		return { items: (old.items ?? []).map(({ origin: _origin, ...item }) => item) };
	},
	checkpointWhen: () => true,
});

export interface PermissionsOptions {
	readonly browser: BrowserToolsOptions;
	readonly confirmActions: () => boolean;
	readonly commit: <T>(change: (tx: Tx) => T | Promise<T>, context: Context) => Promise<T>;
}

const endedCalls = async (api: HookApi, parent: TaskId, context: Context) =>
	((await api.snapshot(LiveDoc, api.conversationId, context))?.nestedTools ?? []).filter((slot) => slot.parentTaskId === parent && slot.status === "done");

type EndedCall = Awaited<ReturnType<typeof endedCalls>>[number];
const wasDeclined = ({ summary }: EndedCall) => summary?.isError === true && summary.error?.includes(DECLINED) === true;

/** A rule failure is left for `execute` so the tool fails with its own error rather than a gate block. */
const tryRule = async (rule: PermissionRule, args: Record<string, unknown>, env: PermissionEnv): Promise<PermissionSpec | null> => {
	try {
		return await rule(args, env);
	} catch {
		return null;
	}
};

/** One gate for every tool's declared permissions: asks once per call, and approved calls run only after the answer. */
export function permissionsExtension(options: PermissionsOptions): Extension {
	return defineExtension({
		name: "oshawott.approvals",
		hooks: [hook(ToolTask, {
			beforeTool: async (call, api, context) => {
				const agent = await api.agent(context);
				const tool = agent.callable.find(({ name }) => name === call.name) ?? agent.tools.find(({ name }) => name === call.name);
				const rule = tool && permissionRuleOf(tool);
				if (!rule) return undefined;
				if (call.parent && (await endedCalls(api, call.parent.taskId, context)).some(wasDeclined)) return { block: NOT_AFTER_DECLINE };

				const callApi: BrowserCallApi = {
					conversationId: api.conversationId,
					checkpoint: undefined,
					snapshot: api.snapshot,
					commit: (change, ctx) => options.commit(change, ctx),
					now: () => api.now(),
				};
				const env: PermissionEnv = { call: new BrowserCall(options.browser, callApi, context), context };

				const answer = await api.readSignal(Answer, ANSWER, context);
				if (answer?.kind === "value") {
					if (!answer.value.allow) return { block: DECLINED };
					const current = await tryRule(rule, call.arguments, env);
					const asked = await api.memo<string>(PLACE_MEMO, context);
					return current !== null && asked !== undefined && current.place !== asked ? { block: MOVED } : undefined;
				}

				const id = String(api.taskId);
				const items = (await api.snapshot(ApprovalsDoc, api.conversationId, context))?.items ?? [];
				if (items.some((item) => item.id === id)) return { sleep: { signals: [Answer.key(ANSWER)] } };

				const spec = await tryRule(rule, call.arguments, env);
				if (!spec || policyAction(spec.capability, options.confirmActions()) === "allow") return undefined;
				await api.memo(PLACE_MEMO, spec.place, context);
				const item: ApprovalItem = {
					id, taskId: api.taskId, place: spec.place, tool: call.name, target: spec.target, site: spec.site,
					...(spec.code === undefined ? {} : { code: spec.code }), ...(spec.sends === undefined ? {} : { sends: spec.sends }),
					...(spec.handoff === undefined ? {} : { handoff: spec.handoff }),
				};
				await options.commit(async (tx) => {
					const doc = await tx.doc(ApprovalsDoc, api.conversationId);
					doc.items = [...doc.items.filter((each) => each.id !== id), item];
				}, context);
				return { sleep: { signals: [Answer.key(ANSWER)] } };
			},
			afterTool: async (call, result, api, context) => {
				const id = String(api.taskId);
				if ((await api.snapshot(ApprovalsDoc, api.conversationId, context))?.items.some((item) => item.id === id)) {
					await options.commit(async (tx) => {
						const doc = await tx.doc(ApprovalsDoc, api.conversationId);
						doc.items = doc.items.filter((item) => item.id !== id);
					}, context);
				}
				if (call.name !== CODEMODE_TOOL_NAME || result.diagnostics?.some(({ code }) => code !== undefined && CUT_OFF.has(code))) return undefined;
				const ended = await endedCalls(api, api.taskId, context);
				const output = result.output ?? [];
				const told = output.some((part) => part.type === "text" && part.text.includes(DECLINED));
				return !told && ended.some(wasDeclined) ? { ...result, output: [...output, { type: "text", text: `\n\n${DECLINED}` }] } : undefined;
			},
		})],
	});
}

export async function decideApproval(harness: Harness, conversationId: ConversationId, id: string, decision: ApprovalDecision, context: Context) {
	await harness.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, conversationId);
		const item = doc.items.find((each) => each.id === id);
		if (!item) return;
		await tx.signal(item.taskId, Answer, ANSWER, { allow: decision === "allow" });
		doc.items = doc.items.filter((each) => each.id !== id);
	}, context);
}
