import { extensionOf, mimeForPath, TEXT_EXTENSIONS } from "../lib/mime.ts";

const LANGUAGES: Record<string, string> = {
	json: "json", jsonl: "json",
	js: "javascript", mjs: "javascript", ts: "typescript", tsx: "typescript", py: "python",
	css: "css", html: "xml", xml: "xml", yaml: "yaml", yml: "yaml", sh: "bash", sql: "sql",
};
const SNIFF_WINDOW = 8192;

type PreviewKind =
	| { type: "image" | "audio" | "video"; mime: string }
	| { type: "text"; language?: string }
	| { type: "binary" };

function trimPartialUtf8(bytes: Uint8Array): Uint8Array {
	for (let i = bytes.length - 1; i >= 0 && bytes.length - i <= 4; i--) {
		const byte = bytes[i]!;
		if (byte < 0x80) break;
		if (byte >= 0xC0) {
			const length = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : 2;
			return i + length > bytes.length ? bytes.subarray(0, i) : bytes;
		}
	}
	return bytes;
}

function sniffText(bytes: Uint8Array): boolean {
	const head = trimPartialUtf8(bytes.subarray(0, SNIFF_WINDOW));
	if (head.includes(0)) return false;
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(head);
		return true;
	} catch {
		return false;
	}
}

export function languageForPath(path: string): string | undefined {
	return LANGUAGES[extensionOf(path)];
}

export function previewKind(path: string, bytes: Uint8Array): PreviewKind {
	const mime = mimeForPath(path);
	const media = /^(image|audio|video)\//.exec(mime)?.[1] as "image" | "audio" | "video" | undefined;
	if (media) return { type: media, mime };
	if (TEXT_EXTENSIONS.has(extensionOf(path))) return { type: "text", language: languageForPath(path) };
	return sniffText(bytes) ? { type: "text" } : { type: "binary" };
}
