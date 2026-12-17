import { type ConversationId, defineDoc, defineSignal, type Harness, type TaskId, type ToolExecutionApi, type ToolPark, type Tx } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { bool, obj } from "@earendil-works/pi-schema";
import type { ApprovalDecision, ApprovalView } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";

type ApprovalRequest = Omit<ApprovalView, "id">;
type ApprovalItem = ApprovalView & { taskId: number };

/** What the model reads when the user says no: an instruction, not a failure to work around. */
export const DECLINED = "The user declined this action. Do not retry it or reach the same result another way; ask what they want instead.";

/** The user's answer to the one question a tool call may ask. */
const Answer = defineSignal({ name: "oshawott.approval", version: 1, schema: obj({ allow: bool() }) });
const ANSWER = "answer";

/**
 * The questions a chat's parked tool calls wait on, and the sites the user allowed every action on until their next
 * message; a fork starts with neither.
 */
export const ApprovalsDoc = defineDoc<{ items: ApprovalItem[]; sites?: string[] }>({
	kind: "oshawott.approvals",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
});

/**
 * Asks the user before a tool acts, when `ask`. The call parks holding no Engine, so the question outlives a recycled
 * Engine; the answer wakes it and `execute()` runs again from the top to here: `undefined` once allowed, `DECLINED`
 * once denied, also when what made it ask changed meanwhile. `checkpoint` keeps what only the first run saw, for the
 * rerun (`api.checkpoint`).
 */
export async function approval(api: ToolExecutionApi, ask: boolean, request: ApprovalRequest, context: Context, checkpoint?: JsonValue): Promise<ToolPark | undefined> {
	if (!ask && api.wake === undefined) return undefined;
	const answer = await api.readSignal(Answer, ANSWER, context);
	if (answer?.kind === "value") {
		if (answer.value.allow) return undefined;
		throw new Error(DECLINED);
	}
	const id = String(api.taskId);
	const allowed = await api.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, api.conversationId);
		// Closing a tab the agent did not open always asks: it can lose the user's own work.
		if (request.site && request.tool !== "tab_close" && doc.sites?.includes(request.site)) return true;
		doc.items = [...doc.items.filter((item) => item.id !== id), { ...request, id, taskId: api.taskId }];
		return false;
	}, context);
	if (allowed) return undefined;
	return { kind: "sleep", signals: [Answer.key(ANSWER)], ...(checkpoint === undefined ? {} : { checkpoint }) };
}

/** A tool's `cancel`: a parked call that was stopped no longer asks. */
export async function withdrawApproval(_args: unknown, api: ToolExecutionApi, context: Context): Promise<void> {
	const id = String(api.taskId);
	await api.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, api.conversationId);
		if (doc.items.some((item) => item.id === id)) doc.items = doc.items.filter((item) => item.id !== id);
	}, context);
}

/**
 * Delivers the user's answer and drops the question, which is gone already when another panel answered it.
 * `allowSite` also answers the site's other questions and stops asking about it until the user's next message.
 */
export async function decideApproval(harness: Harness, conversationId: ConversationId, id: string, decision: ApprovalDecision, context: Context) {
	await harness.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, conversationId);
		const item = doc.items.find((each) => each.id === id);
		if (!item) return;
		const answered = decision === "allowSite" && item.site
			? doc.items.filter((each) => each.id === id || (each.site === item.site && each.tool !== "tab_close"))
			: [item];
		// Before the commit's first write, as `tx.signal()` requires. A call stopped meanwhile answers `closed`.
		for (const each of answered) await tx.signal(each.taskId as TaskId, Answer, ANSWER, { allow: decision !== "deny" });
		doc.items = doc.items.filter((each) => !answered.includes(each));
		if (decision === "allowSite" && item.site && !doc.sites?.includes(item.site)) doc.sites = [...doc.sites ?? [], item.site];
	}, context);
}

/** A new message from the user ends what they allowed for the task before it. */
export async function forgetAllowedSites(tx: Tx, conversationId: ConversationId) {
	const doc = await tx.doc(ApprovalsDoc, conversationId);
	if (doc.sites?.length) doc.sites = [];
}
