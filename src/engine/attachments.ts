import type { InputEntry, UserInput } from "@earendil-works/pi-durable";
import type { ImageContent, MutableModels } from "@earendil-works/pi-ai";
import type { AttachmentInput } from "../contracts/chat.ts";
import type { ModelRef } from "../contracts/providers.ts";
import {
	type AttachmentRef, ATTACHMENTS_DIR, cleanFileName, isImageAttachment, MAX_ATTACHMENTS,
	MAX_MESSAGE_ATTACHMENT_BYTES, type StoredAttachment, validateAttachmentBatch,
} from "../lib/attachments.ts";
import { toBase64 } from "../lib/base64.ts";
import { ChordError } from "../lib/chord.ts";
import { MAX_CHAT_FILE_BYTES } from "../lib/file-limits.ts";
import { problem } from "../lib/problems.ts";
import { composeUserContent, userEntry, userInput } from "../lib/user-message.ts";
import { invalid } from "./errors.ts";
import { type FileBackend, resolvePath, WORKSPACE, workspaceBytes } from "./file-store.ts";

type PreparedAttachment = StoredAttachment & { created: boolean };

const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);

export function safeAttachmentPath(path: string): string {
	if (resolvePath(WORKSPACE, path) !== path || !path.startsWith(`${ATTACHMENTS_DIR}/`) || path.length <= ATTACHMENTS_DIR.length + 1) {
		throw new ChordError({ code: "forbidden", message: `Not an attachment of this chat: ${path}` });
	}
	return path;
}

export async function storeAttachments(
	files: FileBackend, chat: number, inputs: readonly AttachmentInput[], now: () => number,
	scope: string, credit: readonly string[] = [],
): Promise<PreparedAttachment[]> {
	if (!inputs.length) return [];
	const validated = validateAttachmentBatch(inputs);
	try {
		return await files.transact(chat, "readwrite", async (tx) => {
			const directory = await tx.get(ATTACHMENTS_DIR);
			if (directory && directory.kind !== "directory") throw new Error(`${ATTACHMENTS_DIR} is not a directory.`);
			let used = await workspaceBytes(tx);
			const paths = new Set<string>();
			const owner = safeId(scope);
			if (!owner) throw new Error("Every attachment batch needs a valid request ID.");
			const planned = inputs.map((input, index) => {
				const id = safeId(input.id);
				if (!id) throw new Error("Every attachment needs a valid ID.");
				const path = safeAttachmentPath(`${ATTACHMENTS_DIR}/${owner}-${id}-${cleanFileName(input.name)}`);
				if (paths.has(path)) throw new Error("Attachment IDs must be unique within a message.");
				paths.add(path);
				return { input, path, metadata: validated[index]! };
			});
			for (const path of new Set(credit)) {
				safeAttachmentPath(path);
				if (paths.has(path)) continue;
				const entry = await tx.get(path);
				if (entry?.kind === "file") used -= entry.size;
			}
			const prepared: PreparedAttachment[] = [];
			for (const { input, path, metadata } of planned) {
				const previous = await tx.get(path);
				if (previous?.kind === "directory") throw new Error(`${path} is a directory.`);
				if (previous) {
					const old = await tx.data(path);
					const identical = old?.length === input.data.length && input.data.every((byte, index) => old[index] === byte);
					if (!identical) throw new Error(`${input.name}: this attachment ID was already used with different bytes.`);
				}
				used += input.data.length - (previous?.size ?? 0);
				if (used > MAX_CHAT_FILE_BYTES) throw problem("problem.quota");
				prepared.push({ ...metadata, path, id: input.id, data: input.data, created: previous === undefined });
			}
			tx.put(ATTACHMENTS_DIR, { kind: "directory", size: 0, mtimeMs: now() });
			for (const item of prepared) tx.put(item.path, { kind: "file", size: item.data.length, mtimeMs: now() }, item.data);
			return prepared;
		});
	} catch (error) {
		if (error instanceof ChordError) throw error;
		return invalid(error instanceof Error ? error.message : String(error));
	}
}

export async function discardAttachments(files: FileBackend, chat: number, paths: readonly string[]): Promise<void> {
	if (!paths.length) return;
	for (const path of paths) safeAttachmentPath(path);
	await files.transact(chat, "readwrite", async (tx) => {
		for (const path of paths) tx.delete(path);
	});
}

export const rollbackAttachments = (files: FileBackend, chat: number, prepared: readonly PreparedAttachment[]) =>
	discardAttachments(files, chat, prepared.filter((item) => item.created).map((item) => item.path)).catch(() => undefined);

const imageOf = (item: StoredAttachment): ImageContent => ({ type: "image", data: toBase64(item.data), mimeType: item.mimeType });

export type QueuedInput = { content: UserInput; entry?: InputEntry };

export function inputForSend(text: string, attachments: readonly StoredAttachment[]): QueuedInput {
	const entry = userEntry(text, attachments);
	return { content: composeUserContent(text, attachments, attachments.filter(isImageAttachment).map(imageOf)), ...(entry ? { entry } : {}) };
}

function matchImagesByIndex(content: UserInput, attachments: readonly AttachmentRef[]) {
	const images = typeof content === "string" ? [] : content.filter((block): block is ImageContent => block.type === "image");
	const imageAttachments = attachments.filter(isImageAttachment);
	return {
		byPath: new Map(imageAttachments.map((item, index) => [item.path, images[index]] as const)),
		unattached: images.slice(imageAttachments.length),
	};
}

export function inputForUpdate(
	input: QueuedInput,
	text: string | undefined,
	added: readonly StoredAttachment[],
	removed: ReadonlySet<string>,
): QueuedInput {
	const current = userInput(input.entry, input.content);
	for (const path of removed) {
		safeAttachmentPath(path);
		if (!current.attachments.some((item) => item.path === path)) throw problem("problem.queueAttachment", path);
	}
	const addedPaths = new Set(added.map((item) => item.path));
	const refs = [...current.attachments.filter((item) => !removed.has(item.path) && !addedPaths.has(item.path)), ...added];
	if (refs.length > MAX_ATTACHMENTS) throw problem("problem.count", MAX_ATTACHMENTS);
	if (refs.reduce((sum, item) => sum + item.size, 0) > MAX_MESSAGE_ATTACHMENT_BYTES) {
		throw problem("problem.messageSize");
	}
	const currentImages = matchImagesByIndex(input.content, current.attachments);
	const addedByPath = new Map(added.map((item) => [item.path, imageOf(item)] as const));
	const images = refs.filter(isImageAttachment).map((item) => {
		const image = addedByPath.get(item.path) ?? currentImages.byPath.get(item.path);
		if (!image) throw problem("problem.queueImage", item.path);
		return image;
	});
	images.push(...currentImages.unattached);
	const nextText = text ?? current.text;
	if (!nextText.trim() && !refs.length && !images.length) throw problem("problem.empty");
	return { content: composeUserContent(nextText, refs, images), entry: userEntry(nextText, refs) };
}

export function requireContentVision(models: MutableModels, ref: ModelRef | null | undefined, content: UserInput, queued = false) {
	if (typeof content === "string" || !content.some((block) => block.type === "image")) return;
	if (!ref) throw problem("problem.needVision");
	const model = models.getModel(ref.provider, ref.modelId);
	if (!model) throw problem("problem.visionUnavailable", ref.modelId);
	if (!model.input.includes("image")) throw problem(queued ? "problem.queuedVision" : "problem.vision", model.name ?? model.id);
}

export const attachmentPaths = (input: QueuedInput) => userInput(input.entry, input.content).attachments.map((item) => item.path);
