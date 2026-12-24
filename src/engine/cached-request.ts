import { contentText, type Message, type Models } from "@earendil-works/pi-ai";
import { AgentDoc, type ConversationId, type DocumentReader, ProviderDoc } from "@earendil-works/pi-durable";
import type { Context } from "../lib/chord.ts";
import { trimPageReads } from "./context-trim.ts";

interface CachedRequest {
	readonly docs: Pick<DocumentReader, "snapshot">;
	readonly models: Models;
	readonly conversation: ConversationId;
	readonly messages: readonly Message[];
	readonly instruction: string;
	readonly now: number;
	readonly signal?: AbortSignal | undefined;
	readonly timeoutMs?: number;
}

/**
 * Sends a chat's own request again with one more message, so the provider reads all but the instruction from its prompt
 * cache. Anything that differs from a turn's request loses the cache: the messages, the thinking level, and the output
 * cap, which some models derive their thinking budget from. Only an answer of plain text counts.
 */
export async function askFromCache(request: CachedRequest, context: Context): Promise<string | undefined> {
	const { docs, models, conversation, messages, instruction, now, signal, timeoutMs } = request;
	const [agent, provider] = await Promise.all([docs.snapshot(AgentDoc, conversation, context), docs.snapshot(ProviderDoc, conversation, context)]);
	const model = agent?.model && models.getModel(agent.model.provider, agent.model.modelId);
	if (!model || signal?.aborted) return undefined;
	const thinking = agent.thinkingLevel ?? "off";
	const answer = await models.completeSimple(model, {
		messages: [...trimPageReads(messages), { role: "user", content: instruction, timestamp: now }],
	}, {
		maxRetries: 0,
		// This side request must not become the state the provider continues the chat from.
		disableContinuation: true,
		...(signal ? { signal } : {}),
		...(timeoutMs === undefined ? {} : { timeoutMs }),
		...(provider?.sessionId === undefined ? {} : { sessionId: provider.sessionId }),
		...(thinking === "off" ? {} : { reasoning: thinking }),
	});
	if (signal?.aborted || answer.stopReason !== "stop" || answer.content.some((block) => block.type === "toolCall")) return undefined;
	return contentText(answer.content).trim() || undefined;
}
