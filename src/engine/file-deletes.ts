import type { ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import type { Context } from "../lib/chord.ts";
import { discardAttachments, safeAttachmentPath } from "./attachments.ts";
import { ChatsDoc, type ChatsState, type FileDelete, FileDeletesDoc } from "./docs.ts";
import type { FileBackend } from "./file-store.ts";

interface FileDeletesOptions {
	readonly harness: Harness;
	readonly files: FileBackend;
	readonly onError: (error: unknown) => void;
}

/**
 * Durable and the file store cannot commit together: a transaction records what to delete, and the deletion that
 * follows it is retried on the next start until it succeeds.
 */
export class FileDeletes {
	readonly #options: FileDeletesOptions;

	constructor(options: FileDeletesOptions) {
		this.#options = options;
	}

	async recordAttachments(tx: Tx, conversation: number, paths: readonly string[]) {
		const unique = [...new Set(paths)].map(safeAttachmentPath);
		if (unique.length) (await tx.doc(FileDeletesDoc)).pending.push({ kind: "attachments", id: crypto.randomUUID(), conversation, paths: unique });
	}

	finishAttachments(conversation: number, context: Context) {
		return this.#finishEach((intent) => intent.kind === "attachments" && intent.conversation === conversation, context);
	}

	/** Stops the conversations' runs and deletes their files once `remove` has taken them off the chat list. */
	async deleteConversations(ids: readonly number[], remove: (state: ChatsState) => void, context: Context) {
		const intents = ids.map((conversation): FileDelete => ({ kind: "conversation", id: crypto.randomUUID(), conversation }));
		await this.#options.harness.commit(async (tx) => {
			remove(await tx.doc(ChatsDoc));
			const outbox = await tx.doc(FileDeletesDoc);
			outbox.pending = [...outbox.pending.filter((pending) => !ids.includes(pending.conversation)), ...intents];
		}, context);
		for (const intent of intents) await this.#finish(intent, context);
	}

	resume(context: Context) {
		return this.#finishEach(() => true, context);
	}

	async #finishEach(wanted: (intent: FileDelete) => boolean, context: Context) {
		const { harness, onError } = this.#options;
		const pending: readonly FileDelete[] = (await harness.snapshot(FileDeletesDoc, context))?.pending ?? [];
		for (const intent of pending.filter(wanted)) await this.#finish(intent, context).catch(onError);
	}

	async #finish(intent: FileDelete, context: Context) {
		const { harness, files } = this.#options;
		if (intent.kind === "attachments") {
			await discardAttachments(files, intent.conversation, intent.paths);
		} else {
			const conversation = await harness.conversation(intent.conversation as ConversationId, context);
			await conversation?.abort(context, { background: true });
			await files.clear(intent.conversation);
		}
		await harness.commit(async (tx) => {
			const outbox = await tx.doc(FileDeletesDoc);
			outbox.pending = outbox.pending.filter((pending) => pending.id !== intent.id);
		}, context);
	}
}
