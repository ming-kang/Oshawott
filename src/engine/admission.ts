import { AgentDoc, type Conversation, type InputSubmissionDraft, type SubmissionId, type Tx } from "@earendil-works/pi-durable";
import { forgetAllowedSites } from "./approvals.ts";
import { requireContentVision } from "./attachments.ts";
import { WorkspaceDoc, type WorkspaceChat, type WorkspaceState } from "./docs.ts";
import { type FacetServices, gone } from "./facet-services.ts";

type Admission =
	| { readonly admitted: false; readonly submissionId: SubmissionId }
	| { readonly admitted: true; readonly submissionId: SubmissionId; readonly summary: WorkspaceChat; readonly workspace: WorkspaceState };

/**
 * Admits a user input to the chat inside the caller's transaction, after the checks that must hold on the admission
 * line: another panel may remove this chat, or admit this request, meanwhile. A request already admitted stores nothing.
 */
export async function admitInput(
	services: Pick<FacetServices, "models" | "now">, tx: Tx, target: Conversation, chatId: number, draft: InputSubmissionDraft, requestId: string,
): Promise<Admission> {
	const existing = await tx.submissionByRequest(target.id, requestId);
	if (existing) return { admitted: false, submissionId: existing.id };
	const workspace = await tx.doc(WorkspaceDoc);
	const summary = workspace.chats.find((chat) => chat.id === chatId);
	if (!summary) throw gone(chatId);
	const agent = await tx.doc(AgentDoc, target.id);
	requireContentVision(services.models, agent.model, draft.content);
	const submissionId = await target.admit(tx, draft);
	await forgetAllowedSites(tx, target.id);
	summary.updatedAt = services.now();
	return { admitted: true, submissionId, summary, workspace };
}
