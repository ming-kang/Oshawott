import { AgentDoc, type Conversation, type InputSubmissionDraft, type SubmissionId, type Tx } from "@earendil-works/pi-durable";
import { forgetAllowedSites } from "./approvals.ts";
import { requireContentVision } from "./attachments.ts";
import { touchVersion } from "./chats.ts";
import type { EngineServices } from "./facet-services.ts";

export async function admitInput(
	services: Pick<EngineServices, "models" | "now">, tx: Tx, target: Conversation, draft: InputSubmissionDraft & { requestId: string },
): Promise<{ admitted: boolean; submissionId: SubmissionId }> {
	const existing = await tx.submissionByRequest(target.id, draft.requestId);
	if (existing) return { admitted: false, submissionId: existing.id };
	const agent = await tx.doc(AgentDoc, target.id);
	requireContentVision(services.models, agent.model, draft.content);
	const submissionId = await target.admit(tx, draft);
	await forgetAllowedSites(tx, target.id);
	await touchVersion(tx, target.id, services.now());
	return { admitted: true, submissionId };
}
