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
import { problem } from "../lib/problems.ts";
import { composeUserContent, userEntry, userInput } from "../lib/user-message.ts";
import { resolvePath } from "../lib/workspace-path.ts";
import { invalid } from "./errors.ts";
import type { FileEntry } from "./workspace/entries.ts";
import { chatRoot, type Workspace, WorkspaceFull } from "./workspace/workspace.ts";

type PreparedAttachment = StoredAttachment & { created: boolean };

const DIRECTORY_UNTIL_0_4 = "/workspace/attachments/";

const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);

/** Messages from before 0.5 name attachments by their path at the time. */
export function safeAttachmentPath(path: string): string {
	const current = path.startsWith(DIRECTORY_UNTIL_0_4) ? `${ATTACHMENTS_DIR}/${path.slice(DIRECTORY_UNTIL_0_4.length)}` : path;
	if (resolvePath("/", current) !== current || !current.startsWith(`${ATTACHMENTS_DIR}/`)) {
		throw new ChordError({ code: "forbidden", message: `Not an attachment of this chat: ${path}` });
	}
	return current;
}

async function storeAttachment(workspace: Workspace, chat: number, input: AttachmentInput, path: string): Promise<boolean> {
	const stored = chatRoot(chat) + path;
	const previous = await workspace.read((tx) => tx.get(stored)) as FileEntry | undefined;
	if (!previous) {
		await workspace.writeContent(input.data, undefined, (tx, parts) =>
			tx.put(stored, { kind: "file", size: input.data.length, mtimeMs: workspace.now(), writer: null, parts }));
		return true;
	}
	const old = new Uint8Array(await (await workspace.content.blobOf(previous.parts)).arrayBuffer());
	if (old.length !== input.data.length || input.data.some((byte, index) => old[index] !== byte)) {
		throw new Error(`${input.name}: this attachment ID was already used with different bytes.`);
	}
	return false;
}

export async function storeAttachments(workspace: Workspace, chat: number, inputs: readonly AttachmentInput[], scope: string): Promise<PreparedAttachment[]> {
	if (!inputs.length) return [];
	const validated = validateAttachmentBatch(inputs);
	const prepared: PreparedAttachment[] = [];
	try {
		const owner = safeId(scope);
		if (!owner) throw new Error("Every attachment batch needs a valid request ID.");
		const paths = inputs.map((input) => {
			const id = safeId(input.id);
			if (!id) throw new Error("Every attachment needs a valid ID.");
			return safeAttachmentPath(`${ATTACHMENTS_DIR}/${owner}-${id}-${cleanFileName(input.name)}`);
		});
		if (new Set(paths).size < paths.length) throw new Error("Attachment IDs must be unique within a message.");
		for (const [index, input] of inputs.entries()) {
			const path = paths[index]!;
			const created = await storeAttachment(workspace, chat, input, path);
			prepared.push({ ...validated[index]!, path, id: input.id, data: input.data, created });
		}
		return prepared;
	} catch (error) {
		await rollbackAttachments(workspace, chat, prepared);
		if (error instanceof ChordError) throw error;
		if (error instanceof WorkspaceFull) throw problem("problem.quota");
		return invalid(error instanceof Error ? error.message : String(error));
	}
}

export async function discardAttachments(workspace: Workspace, chat: number, paths: readonly string[]): Promise<void> {
	if (!paths.length) return;
	const stored = paths.map((path) => chatRoot(chat) + safeAttachmentPath(path));
	await workspace.write(async (tx) => {
		for (const path of stored) await tx.delete(path);
	});
}

export const rollbackAttachments = (workspace: Workspace, chat: number, prepared: readonly PreparedAttachment[]) =>
	discardAttachments(workspace, chat, prepared.filter((item) => item.created).map((item) => item.path)).catch(() => undefined);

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
