import { type ConversationId, defineDoc, defineSignal, type Harness, InboxDoc, type TaskId, type ToolExecutionApi, type ToolPark, type Tx } from "@earendil-works/pi-durable";
import { bool, obj } from "@earendil-works/pi-schema";
import type { ApprovalDecision, ApprovalView } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";
import { isHttpUrl } from "../platform/patterns.ts";

type ApprovalRequest = Omit<ApprovalView, "id" | "origin"> & { url?: string };
type ApprovalItem = ApprovalView & { taskId: number };

/** What the model reads when the user says no: an instruction, not a failure to work around. */
export const DECLINED = "The user declined this action. Do not retry it or reach the same result another way; ask what they want instead.";

/** The user's answer to the one question a tool call may ask. */
const Answer = defineSignal({ name: "oshawott.approval", version: 1, schema: obj({ allow: bool() }) });
const ANSWER = "answer";

/**
 * A version's parked questions and exact origins granted until the next input; a fork starts with neither.
 */
export const ApprovalsDoc = defineDoc<{ items: ApprovalItem[]; origins?: string[] }>({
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
 * once denied, also when what made it ask changed meanwhile. The checkpoint keeps what only the first run saw, for the
 * rerun (`api.checkpoint`).
 */
export async function approval(api: ToolExecutionApi, ask: boolean, { url, ...request }: ApprovalRequest, context: Context, note?: string): Promise<ToolPark | undefined> {
	if (!ask && api.wake === undefined) return undefined;
	// Display names (including legacy `sites` and local filenames) are never authority.
	const origin = request.tool !== "tab_close" && url && isHttpUrl(url) ? new URL(url).origin : undefined;
	const answer = await api.readSignal(Answer, ANSWER, context);
	if (answer?.kind === "value") {
		// Re-resolving a tab after sleep may find a different site.
		const parked = api.checkpoint as { origin?: string } | undefined;
		if (answer.value.allow && (!parked?.origin || parked.origin === origin)) return undefined;
		throw new Error(DECLINED);
	}
	const id = String(api.taskId);
	const allowed = await api.commit(async (tx) => {
		const doc = await tx.doc(ApprovalsDoc, api.conversationId);
		// A queued user input can take effect without another send. Don't grant across that boundary.
		const scoped = origin && !(await tx.doc(InboxDoc, api.conversationId)).items.some((item) => item.mode !== "write");
		if (scoped && doc.origins?.includes(origin)) return true;
		const item = { ...request, id, taskId: api.taskId, ...(scoped ? { origin } : {}) };
		doc.items = [...doc.items.filter((each) => each.id !== id), item];
		return false;
	}, context);
	if (allowed) return undefined;
	return { kind: "sleep", signals: [Answer.key(ANSWER)], checkpoint: { ...(note ? { note } : {}), ...(origin ? { origin } : {}) } };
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
	// A signal writes the task table. Durable permits no further signal reads in that commit,
	// so wake siblings one at a time, rechecking the grant after every possible user input.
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

/** A new message from the user ends what they allowed for the task before it. */
export async function forgetAllowedSites(tx: Tx, conversationId: ConversationId) {
	const doc = await tx.doc(ApprovalsDoc, conversationId);
	delete doc.origins;
	for (const item of doc.items) delete item.origin;
}
