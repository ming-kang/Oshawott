// Durable and the file database cannot commit atomically, so deletion is coordinated by a retryable durable intent.
import type { ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import type { Context } from "../lib/chord.ts";
import { discardAttachments, safeAttachmentPath } from "./attachments.ts";
import { FileDeletesDoc, type FileDelete, WorkspaceDoc } from "./docs.ts";
import { type Entry as FileEntry, type FileBackend, WORKSPACE } from "./files.ts";

async function finishDelete(harness: Harness, files: FileBackend, intent: FileDelete, context: Context) {
	if (intent.paths) {
		await discardAttachments(files, intent.chat, intent.paths);
	} else {
		const conversation = await harness.conversation(intent.chat as ConversationId, context);
		await conversation?.abort(context, { background: true });
		await files.clear(intent.chat);
	}
	await harness.commit(async (tx) => {
		const outbox = await tx.doc(FileDeletesDoc);
		outbox.pending = outbox.pending.filter((pending) => pending.id !== intent.id);
	}, context);
}

/** Removes the chats from the list and deletes their files, in one commit for the list. */
export async function deleteChatFiles(harness: Harness, files: FileBackend, ids: readonly number[], context: Context) {
	const removed = new Set(ids);
	const intents = await harness.commit(async (tx) => {
		const workspace = await tx.doc(WorkspaceDoc);
		workspace.chats = workspace.chats.filter((chat) => !removed.has(chat.id));
		const recorded: FileDelete[] = [];
		for (const id of removed) recorded.push(await intendChatDelete(tx, id));
		return recorded;
	}, context);
	for (const intent of intents) await finishDelete(harness, files, intent, context);
}

async function intendChatDelete(tx: Tx, chat: number): Promise<FileDelete> {
	const outbox = await tx.doc(FileDeletesDoc);
	const intent = { id: `chat:${chat}`, chat };
	outbox.pending = [...outbox.pending.filter((pending) => pending.chat !== chat), intent];
	return intent;
}

export async function intendAttachmentDeletes(tx: Tx, chat: number, paths: readonly string[]): Promise<void> {
	const unique = [...new Set(paths)].map(safeAttachmentPath);
	if (!unique.length) return;
	(await tx.doc(FileDeletesDoc)).pending.push({ id: crypto.randomUUID(), chat, paths: unique });
}

async function drainFileDeletes(harness: Harness, files: FileBackend, context: Context, onError: (error: unknown) => void,
	filter: (intent: FileDelete) => boolean) {
	for (const intent of (await harness.snapshot(FileDeletesDoc, context))?.pending ?? []) {
		if (!filter(intent)) continue;
		try {
			await finishDelete(harness, files, intent, context);
		} catch (error) {
			onError(error);
		}
	}
}

export function completeAttachmentDeletes(harness: Harness, files: FileBackend, chat: number, context: Context, onError: (error: unknown) => void) {
	return drainFileDeletes(harness, files, context, onError, (intent) => intent.chat === chat && intent.paths !== undefined);
}

export async function resumeFileDeletes(harness: Harness, files: FileBackend, context: Context, onError: (error: unknown) => void) {
	const workspace = await harness.snapshot(WorkspaceDoc, context);
	if (workspace?.pendingFileDeletes !== undefined) {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(WorkspaceDoc);
			for (const chat of doc.pendingFileDeletes ?? []) await intendChatDelete(tx, chat);
			delete doc.pendingFileDeletes;
		}, context);
	}
	await drainFileDeletes(harness, files, context, onError, () => true);
}

/** Copies the workspace of chat `from` into chat `to`; the caller removes a partial copy on failure. */
export async function copyChatFiles(files: FileBackend, from: number, to: number, now: () => number): Promise<void> {
	const copied = await files.transact(from, "readonly", async (tx) => {
		const entries: [string, FileEntry][] = [];
		for (const [path, file] of await tx.below(WORKSPACE)) entries.push([path, file]);
		return { root: await tx.get(WORKSPACE), files: entries };
	});
	await files.transact(to, "readwrite", async (tx) => {
		tx.put(WORKSPACE, copied.root ?? { kind: "directory", size: 0, mtimeMs: now() });
		for (const [path, file] of copied.files) if (file.kind !== "file") tx.put(path, file);
	});
	// File data copies in size-bounded batches, so a large workspace never sits whole in memory.
	const COPY_BATCH_BYTES = 8 * 1024 * 1024;
	let pending: [string, FileEntry][] = [];
	let pendingBytes = 0;
	const copyBatch = async () => {
		if (!pending.length) return;
		const group = pending;
		pending = [];
		pendingBytes = 0;
		const reads = await files.transact(from, "readonly", async (tx) =>
			Promise.all(group.map(async ([path, file]): Promise<[string, FileEntry, Uint8Array]> =>
				[path, file, (await tx.data(path)) ?? new Uint8Array()])));
		await files.transact(to, "readwrite", async (tx) => {
			for (const [path, file, data] of reads) tx.put(path, file, data);
		});
	};
	for (const [path, file] of copied.files) {
		if (file.kind !== "file") continue;
		pending.push([path, file]);
		pendingBytes += file.size ?? 0;
		if (pendingBytes >= COPY_BATCH_BYTES) await copyBatch();
	}
	await copyBatch();
}
