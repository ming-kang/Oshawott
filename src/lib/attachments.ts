import { completeImage, IMAGE_MIME_TYPES, imageDimensions, type ImageMimeType, sniffImage } from "./image-format.ts";
import { extensionOf, IMAGE_EXTENSIONS, isTextMime, TEXT_EXTENSIONS } from "./mime.ts";
import { problem } from "./problems.ts";
import { nameOf } from "./workspace-path.ts";

export const ATTACHMENTS_DIR = "/attachments";

const STORED_FOR = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-){2}/;
/** An attachment's stored name begins with the ids of its message and of itself. */
export const shownName = (path: string) => path.startsWith(`${ATTACHMENTS_DIR}/`) ? nameOf(path).replace(STORED_FOR, "") : nameOf(path);
export const MAX_ATTACHMENTS = 8;
export const MAX_TEXT_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const PI_INLINE_IMAGE_BASE64_CHARS = 4.5 * 1024 * 1024;
const MAX_IMAGE_ATTACHMENT_BYTES = PI_INLINE_IMAGE_BASE64_CHARS / 4 * 3;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 24 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 2000;
export const ATTACHMENT_ACCEPT = [...IMAGE_MIME_TYPES, "text/*", ...[...TEXT_EXTENSIONS].map((extension) => `.${extension}`)].join(",");

type AttachmentFile = { name: string; mimeType: string; data: Uint8Array };
export type AttachmentRef = {
	path: string;
	name: string;
	mimeType: string;
	size: number;
	lines?: number;
	width?: number;
	height?: number;
};
export type StoredAttachment = AttachmentRef & { id: string; data: Uint8Array };

export function cleanFileName(name: string): string {
	const cleaned = name.normalize("NFKC").replace(/[\\/<>:"\u0000-\u001f\u007f]/g, "-").replace(/^\.+/, "").trim();
	return (cleaned || "attachment").slice(0, 160);
}

export function validateAttachment(input: AttachmentFile): Omit<AttachmentRef, "path"> {
	const name = cleanFileName(input.name);
	const declared = input.mimeType.toLowerCase().split(";", 1)[0]!.trim();
	const sniffed = sniffImage(input.data);
	const extension = extensionOf(name);
	const imageExtension = IMAGE_EXTENSIONS[extension];
	if (sniffed || declared.startsWith("image/") || imageExtension) {
		if (!sniffed) throw problem("problem.invalidImage", name);
		if (declared && declared !== sniffed && declared !== "application/octet-stream") {
			throw problem("problem.declaredType", name, declared, sniffed);
		}
		if (imageExtension && imageExtension !== sniffed) throw problem("problem.extension", name, sniffed);
		if (!completeImage(input.data, sniffed)) throw problem("problem.incomplete", name, sniffed);
		if (input.data.length > MAX_IMAGE_ATTACHMENT_BYTES) {
			throw problem("problem.imageSize", name);
		}
		const dimensions = imageDimensions(input.data, sniffed);
		if (!dimensions || dimensions.width < 1 || dimensions.height < 1) throw problem("problem.dimensions", name);
		if (dimensions.width > MAX_IMAGE_DIMENSION || dimensions.height > MAX_IMAGE_DIMENSION) {
			throw problem("problem.pixels", name, MAX_IMAGE_DIMENSION);
		}
		return { name, mimeType: sniffed, size: input.data.length, ...dimensions };
	}
	const generic = !declared || declared === "application/octet-stream";
	const declaredText = isTextMime(declared);
	if (!generic && !declaredText) throw problem("problem.mime", name, declared);
	if (!declaredText && !TEXT_EXTENSIONS.has(extension)) {
		throw problem("problem.fileType", name);
	}
	if (input.data.length > MAX_TEXT_ATTACHMENT_BYTES) throw problem("problem.textSize", name);
	let decoded: string;
	try {
		decoded = new TextDecoder("utf-8", { fatal: true }).decode(input.data);
	} catch {
		throw problem("problem.encoding", name);
	}
	return { name, mimeType: declaredText ? declared : "text/plain", size: input.data.length, lines: decoded.length ? decoded.split("\n").length : 0 };
}

export function validateAttachmentBatch(inputs: readonly AttachmentFile[]) {
	if (inputs.length > MAX_ATTACHMENTS) throw problem("problem.count", MAX_ATTACHMENTS);
	const bytes = inputs.reduce((sum, input) => sum + input.data.length, 0);
	if (bytes > MAX_MESSAGE_ATTACHMENT_BYTES) throw problem("problem.messageSize");
	return inputs.map(validateAttachment);
}

export const isImageAttachment = (item: Pick<AttachmentRef, "mimeType">) => IMAGE_MIME_TYPES.includes(item.mimeType as ImageMimeType);
