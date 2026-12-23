const IMAGE_MIME: Record<string, string> = {
	png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
	webp: "image/webp", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml",
};
const TEXT_EXTENSIONS = new Set("txt md json jsonl csv tsv log js mjs ts tsx py css html xml yaml yml sh sql toml ini".split(" "));
const LANGUAGES: Record<string, string> = {
	json: "json", jsonl: "json",
	js: "javascript", mjs: "javascript", ts: "typescript", tsx: "typescript", py: "python",
	css: "css", html: "xml", xml: "xml", yaml: "yaml", yml: "yaml", sh: "bash", sql: "sql",
};
const SNIFF_WINDOW = 8192;

type PreviewKind =
	| { type: "image"; mime: string }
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
	const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
	return LANGUAGES[extension];
}

export function previewKind(path: string, bytes: Uint8Array): PreviewKind {
	const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
	const mime = IMAGE_MIME[extension];
	if (mime) return { type: "image", mime };
	if (TEXT_EXTENSIONS.has(extension)) return { type: "text", language: languageForPath(path) };
	return sniffText(bytes) ? { type: "text" } : { type: "binary" };
}
