import { type ConversationId, defineDoc, defineSignal, type Harness, type TaskId, type ToolExecutionApi, type ToolPark } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { bool, obj } from "@earendil-works/pi-schema";
import type { ApprovalDecision, ApprovalView } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";

export type ApprovalRequest = Omit<ApprovalView, "id">;
type ApprovalItem = ApprovalView & { taskId: number };

/** What the model reads when the user says no: an instruction, not a failure to work around. */
export const DECLINED = "The user declined this action. Do not retry it or reach the same result another way; ask what they want instead.";

/** The user's answer to the one question a tool call may ask. */
const Answer = defineSignal({ name: "oshawott.approval", version: 1, schema: obj({ allow: bool() }) });
const ANSWER = "answer";

/** The questions a chat's parked tool calls wait on; a fork starts with none. */
export const ApprovalsDoc = defineDoc<{ items: ApprovalItem[] }>({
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
	await api.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, api.conversationId);
		doc.items = [...doc.items.filter((item) => item.id !== id), { ...request, id, taskId: api.taskId }];
	}, context);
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

/** Delivers the user's answer and drops the question, which is gone already when another panel answered it. */
export async function decideApproval(harness: Harness, conversationId: ConversationId, id: string, decision: ApprovalDecision, context: Context) {
	await harness.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, conversationId);
		const item = doc.items.find((each) => each.id === id);
		if (!item) return;
		// Before the commit's first write, as `tx.signal()` requires. A call stopped meanwhile answers `closed`.
		await tx.signal(item.taskId as TaskId, Answer, ANSWER, { allow: decision === "allow" });
		doc.items = doc.items.filter((each) => each.id !== id);
	}, context);
}
