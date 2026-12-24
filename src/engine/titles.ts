import type { MutableModels } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId, Harness, SubmissionId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { askFromCache } from "./cached-request.ts";
import { findVersion } from "./chats.ts";
import { ChatsDoc } from "./docs.ts";

const TITLE_TIMEOUT_MS = 60_000;
const TITLE_REQUEST =
	"Stop here and write a title for the chat list. Name what this chat is about, specifically enough to find it again: the subject, " +
	"site or product rather than the act (\"Harbor tides this week\", not \"Page summary\"). Use the language the user writes in, whatever " +
	"the language of the page. At most 6 words, or 16 characters in Chinese, Japanese or Korean; no quotes, Markdown, emoji or " +
	"closing punctuation. Do not go on with the task or call tools. Reply with the title alone.";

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
	readonly #titled = new Set<EntryId>();

	constructor(options: TitleOptions) {
		this.#options = options;
	}

	/** Names the chat once its first turn is complete, if this message turns out to belong to that turn. */
	schedule(id: number, submissionId: SubmissionId) {
		void this.#run(id as ConversationId, submissionId).catch(() => {});
	}

	close() {
		this.#closing.abort();
	}

	async #run(id: ConversationId, submissionId: SubmissionId) {
		const { harness, models, timeoutMs = TITLE_TIMEOUT_MS } = this.#options;
		const submission = await harness.submission(submissionId, BACKGROUND_CONTEXT);
		const settled = await submission?.wait(BACKGROUND_CONTEXT);
		if (settled?.status !== "done" || settled.type !== "input") return;

		const { answer } = settled;
		const conversation = await harness.conversation(id, BACKGROUND_CONTEXT);
		if (!conversation || answer === undefined || findVersion(await harness.snapshot(ChatsDoc, BACKGROUND_CONTEXT), id)?.chat.name !== null) return;
		const { messages } = await conversation.context(BACKGROUND_CONTEXT, { at: answer });
		const complete = messages.filter((message) => message.role === "assistant" && message.stopReason === "stop");
		if (complete.length !== 1 || complete[0] !== messages.at(-1)) return;
		// Messages that steered the first turn settle with the same answer.
		if (this.#titled.has(answer)) return;
		this.#titled.add(answer);

		const text = await askFromCache({
			docs: harness, models, conversation: id, messages, instruction: TITLE_REQUEST, now: Date.now(),
			signal: AbortSignal.any([this.#closing.signal, AbortSignal.timeout(timeoutMs)]), timeoutMs,
		}, BACKGROUND_CONTEXT);
		const title = text && generatedTitle(text);
		if (!title) return;
		await harness.commit(async (tx) => {
			const chat = findVersion(await tx.doc(ChatsDoc), id)?.chat;
			if (chat?.name === null) chat.name = { by: "model", text: title };
		}, BACKGROUND_CONTEXT);
	}
}
