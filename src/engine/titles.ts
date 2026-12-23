import type { MutableModels } from "@earendil-works/pi-ai";
import { AgentDoc, type ConversationId, type Harness, ProviderDoc, type SubmissionId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { findVersion } from "./chats.ts";
import { ChatsDoc, SettingsDoc } from "./docs.ts";

export const TITLE_TIMEOUT_MS = 15_000;
const TITLE_MAX_TOKENS = 64;
const TITLE_REQUEST =
	"Reply with only a short, specific title for this conversation, in the user's language: at most 48 characters, " +
	"no quotes, no Markdown, no trailing period. Do not call tools.";

export function titleOf(text: string): string {
	const line = text.trim().split("\n")[0]!.replace(/\s+/g, " ");
	const chars = [...line];
	return chars.length > 48 ? `${chars.slice(0, 47).join("")}…` : line;
}

function generatedTitle(text: string): string {
	const cleaned = text.trim().replace(/^(?:title|标题)\s*[:：]\s*/i, "").replace(/^["'“‘]+|["'”’]+$/g, "");
	return titleOf(cleaned);
}

interface TitleOptions {
	readonly harness: Harness;
	readonly models: MutableModels;
	readonly timeoutMs?: number;
}

export class ChatTitles {
	readonly #options: TitleOptions;
	readonly #closing = new AbortController();

	constructor(options: TitleOptions) {
		this.#options = options;
	}

	schedule(id: number, submissionId: SubmissionId) {
		void this.#run(id as ConversationId, submissionId).catch(() => {});
	}

	close() {
		this.#closing.abort();
	}

	async #run(id: ConversationId, submissionId: SubmissionId) {
		const { harness } = this.#options;
		const submission = await harness.submission(submissionId, BACKGROUND_CONTEXT);
		if (!submission) return;
		const settled = await submission.wait(BACKGROUND_CONTEXT);
		if (settled.status !== "done" || settled.type !== "input") return;

		const [target, agent, provider, chats, settings] = await Promise.all([
			harness.conversation(id, BACKGROUND_CONTEXT),
			harness.snapshot(AgentDoc, id, BACKGROUND_CONTEXT),
			harness.snapshot(ProviderDoc, id, BACKGROUND_CONTEXT),
			harness.snapshot(ChatsDoc, BACKGROUND_CONTEXT),
			harness.snapshot(SettingsDoc, BACKGROUND_CONTEXT),
		]);
		if (!target || !settings?.preferences.autoTitle || findVersion(chats, id)?.chat.name !== null) return;
		const view = await target.context(BACKGROUND_CONTEXT);
		const answer = view.entries.find((entry) => entry.id === settled.answer);
		if (answer?.model?.find((message) => message.role === "assistant")?.stopReason !== "stop") return;
		const ref = agent?.model;
		const model = ref ? this.#options.models.getModel(ref.provider, ref.modelId) : undefined;
		if (!model || this.#closing.signal.aborted) return;

		const timeoutMs = this.#options.timeoutMs ?? TITLE_TIMEOUT_MS;
		// A thinking level different from the agent's would invalidate some providers' message cache.
		const thinking = agent?.thinkingLevel ?? "off";
		const result = await this.#options.models.completeSimple(model, {
			messages: [...view.messages, { role: "user", timestamp: Date.now(), content: TITLE_REQUEST }],
		}, {
			signal: AbortSignal.any([this.#closing.signal, AbortSignal.timeout(timeoutMs)]),
			timeoutMs,
			maxRetries: 0,
			...(provider?.sessionId === undefined ? {} : { sessionId: provider.sessionId }),
			...(thinking === "off" ? { maxTokens: TITLE_MAX_TOKENS } : { reasoning: thinking }),
		});
		if (this.#closing.signal.aborted || result.stopReason !== "stop" || result.content.some((block) => block.type === "toolCall")) return;
		const title = generatedTitle(result.content.filter((block) => block.type === "text").map((block) => block.text).join(" "));
		if (!title) return;
		await harness.commit(async (tx) => {
			if (!(await tx.doc(SettingsDoc)).preferences.autoTitle) return;
			const chat = findVersion(await tx.doc(ChatsDoc), id)?.chat;
			if (chat?.name === null) chat.name = { by: "model", text: title };
		}, BACKGROUND_CONTEXT);
	}
}
