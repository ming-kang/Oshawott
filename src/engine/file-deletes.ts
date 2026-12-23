import type { ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import type { Context } from "../lib/chord.ts";
import { discardAttachments, safeAttachmentPath } from "./attachments.ts";
import { ChatsDoc, type ChatsState, type FileDelete, FileDeletesDoc } from "./docs.ts";
import type { Workspace } from "./workspace/workspace.ts";

interface FileDeletesOptions {
	readonly harness: Harness;
	readonly workspace: Workspace;
	readonly onError: (error: unknown) => void;
}

export class FileDeletes {
	readonly #options: FileDeletesOptions;

	constructor(options: FileDeletesOptions) {
		this.#options = options;
	}

	async recordAttachments(tx: Tx, chat: number, paths: readonly string[]) {
		const unique = [...new Set(paths)].map(safeAttachmentPath);
		if (unique.length) (await tx.doc(FileDeletesDoc)).pending.push({ kind: "attachments", id: crypto.randomUUID(), conversation: chat, paths: unique });
	}

	finishAttachments(chat: number, context: Context) {
		return this.#finishEach((intent) => intent.kind === "attachments" && intent.conversation === chat, context);
	}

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
		const { harness, workspace } = this.#options;
		if (intent.kind === "attachments") {
			await discardAttachments(workspace, intent.conversation, intent.paths);
		} else {
			const conversation = await harness.conversation(intent.conversation as ConversationId, context);
			await conversation?.abort(context, { background: true });
			await workspace.clearChat(intent.conversation);
		}
		await harness.commit(async (tx) => {
			const outbox = await tx.doc(FileDeletesDoc);
			outbox.pending = outbox.pending.filter((pending) => pending.id !== intent.id);
		}, context);
	}
}
