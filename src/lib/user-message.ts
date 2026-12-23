import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import type { AttachmentRef } from "./attachments.ts";

type UserContent = UserMessage["content"];

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function attachmentMetadata(attachments: readonly AttachmentRef[]): string {
	if (!attachments.length) return "";
	const lines = attachments.map((item) => {
		const attrs = [
			["path", item.path], ["name", item.name], ["mimeType", item.mimeType], ["size", String(item.size)],
			...(item.lines !== undefined ? [["lines", String(item.lines)]] : []),
			...(item.width !== undefined ? [["width", String(item.width)], ["height", String(item.height)]] : []),
		] as const;
		return `<attachment ${attrs.map(([key, value]) => `${key}="${escape(value)}"`).join(" ")} />`;
	});
	return `<oshawott-attachments>\nThe user's attachments are saved in this chat. Read text or code from its path with read or read_text; do not ask the user to paste it. Image content is attached natively and the same bytes are available at its path.\n${lines.join("\n")}\n</oshawott-attachments>`;
}

export const USER_ENTRY = "oshawott.user";
type UserEntryData = { text: string; attachments: AttachmentRef[] };

export function userEntry(text: string, attachments: readonly AttachmentRef[]): { kind: string; data: UserEntryData } | undefined {
	if (!attachments.length) return undefined;
	const refs = attachments.map(({ path, name, mimeType, size, lines, width, height }) => ({
		path, name, mimeType, size,
		...(lines !== undefined ? { lines } : {}),
		...(width !== undefined && height !== undefined ? { width, height } : {}),
	}));
	return { kind: USER_ENTRY, data: { text, attachments: refs } };
}

const plainText = (content: UserContent) =>
	typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text).join("");

export function userInput(entry: { kind: string; data?: unknown } | undefined, content: UserContent): UserEntryData {
	const data = entry?.kind === USER_ENTRY ? entry.data as Partial<UserEntryData> | undefined : undefined;
	if (typeof data?.text === "string" && Array.isArray(data.attachments)) return { text: data.text, attachments: data.attachments };
	return { text: plainText(content), attachments: [] };
}

export function composeUserContent(text: string, attachments: readonly AttachmentRef[], images: readonly ImageContent[] = []): UserContent {
	if (!attachments.length && !images.length) return text;
	const blocks: Exclude<UserContent, string> = [];
	if (text) blocks.push({ type: "text", text });
	if (attachments.length) blocks.push({ type: "text", text: attachmentMetadata(attachments) });
	blocks.push(...images);
	return blocks;
}
