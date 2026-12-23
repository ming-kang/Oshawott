import { type ConversationId, defineDoc, defineSignal, type Harness, InboxDoc, type TaskId, type ToolExecutionApi, type ToolPark, type Tx } from "@earendil-works/pi-durable";
import { bool, obj } from "@earendil-works/pi-schema";
import type { ApprovalDecision, ApprovalView } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";
import { isHttpUrl } from "../platform/patterns.ts";

type ApprovalRequest = Omit<ApprovalView, "id" | "origin"> & { url?: string };
type ApprovalItem = ApprovalView & { taskId: number };

export const DECLINED = "The user declined this action. Do not retry it or reach the same result another way; ask what they want instead.";

const Answer = defineSignal({ name: "oshawott.approval", version: 1, schema: obj({ allow: bool() }) });
const ANSWER = "answer";

export const ApprovalsDoc = defineDoc<{ items: ApprovalItem[]; origins?: string[] }>({
	kind: "oshawott.approvals",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
});

const hasQueuedUserMessage = async (tx: Tx, conversationId: ConversationId) =>
	(await tx.doc(InboxDoc, conversationId)).items.some((item) => item.mode !== "write");

/** Once the signal arrives, Durable runs `execute()` again from the top to here. */
export async function approval(api: ToolExecutionApi, ask: boolean, { url, ...request }: ApprovalRequest, context: Context, note?: string): Promise<ToolPark | undefined> {
	if (!ask && api.wake === undefined) return undefined;
	const origin = request.tool !== "tab_close" && url && isHttpUrl(url) ? new URL(url).origin : undefined;
	const answer = await api.readSignal(Answer, ANSWER, context);
	if (answer?.kind === "value") {
		const parked = api.checkpoint as { origin?: string } | undefined;
		if (answer.value.allow && (!parked?.origin || parked.origin === origin)) return undefined;
		throw new Error(DECLINED);
	}
	const id = String(api.taskId);
	const allowed = await api.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, api.conversationId);
		const scoped = origin && !(await hasQueuedUserMessage(tx, api.conversationId));
		if (scoped && doc.origins?.includes(origin)) return true;
		const item = { ...request, id, taskId: api.taskId, ...(scoped ? { origin } : {}) };
		doc.items = [...doc.items.filter((each) => each.id !== id), item];
		return false;
	}, context);
	if (allowed) return undefined;
	return { kind: "sleep", signals: [Answer.key(ANSWER)], checkpoint: { ...(note ? { note } : {}), ...(origin ? { origin } : {}) } };
}

export async function withdrawApproval(_args: unknown, api: ToolExecutionApi, context: Context): Promise<void> {
	const id = String(api.taskId);
	await api.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, api.conversationId);
		if (doc.items.some((item) => item.id === id)) doc.items = doc.items.filter((item) => item.id !== id);
	}, context);
}

export async function decideApproval(harness: Harness, conversationId: ConversationId, id: string, decision: ApprovalDecision, context: Context) {
	// A signal writes the task table. Durable permits no further signal reads in that commit.
	let granted: string | undefined;
	do {
		const scope = granted;
		granted = await harness.commit(async (tx) => {
			const doc = await tx.doc(ApprovalsDoc, conversationId);
			if (scope && !doc.origins?.includes(scope)) return;
			const item = scope ? doc.items.find((each) => each.origin === scope && each.tool !== "tab_close")
				: doc.items.find((each) => each.id === id);
			if (!item) return;
			const origin = decision === "allowSite" ? item.origin : undefined;
			if (decision === "allowSite" && (!origin || !isHttpUrl(origin) || new URL(origin).origin !== origin || item.tool === "tab_close")) return;
			const result = await tx.signal(item.taskId as TaskId, Answer, ANSWER, { allow: decision !== "deny" });
			doc.items = doc.items.filter((each) => each.id !== item.id);
			if (scope || result !== "delivered" || !origin) return scope;
			if (!doc.origins?.includes(origin)) doc.origins = [...doc.origins ?? [], origin];
			return origin;
		}, context);
	} while (granted);
}

export async function forgetAllowedSites(tx: Tx, conversationId: ConversationId) {
	const doc = await tx.doc(ApprovalsDoc, conversationId);
	delete doc.origins;
	for (const item of doc.items) delete item.origin;
}
