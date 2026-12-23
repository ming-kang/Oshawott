import type { ImageMimeType } from "./image-format.ts";

export const TEXT_EXTENSIONS = new Set([
	"txt", "text", "log", "md", "markdown", "mdx", "csv", "tsv", "json", "jsonl", "ndjson", "xml", "html", "htm", "css",
	"js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py", "rb", "go", "rs", "java", "c", "h", "cc", "cpp", "hpp",
	"cs", "swift", "kt", "kts", "php", "sh", "bash", "zsh", "fish", "ps1", "sql", "yaml", "yml", "toml", "ini", "cfg",
	"conf", "env", "vue", "svelte", "astro", "graphql", "gql", "proto", "diff", "patch",
]);
const TEXT_MIME_TYPES = new Set([
	"application/json", "application/ld+json", "application/ndjson", "application/xml", "application/xhtml+xml",
	"application/javascript", "application/x-javascript", "application/typescript", "application/x-sh", "application/x-httpd-php",
	"application/sql", "application/toml", "application/yaml", "application/x-yaml", "application/csv", "application/graphql",
]);
export const IMAGE_EXTENSIONS: Record<string, ImageMimeType> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

const COMMON_MIME: Record<string, string> = {
	...IMAGE_EXTENSIONS,
	avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml", ico: "image/x-icon",
	pdf: "application/pdf", zip: "application/zip", gz: "application/gzip", tar: "application/x-tar",
	"7z": "application/x-7z-compressed", rar: "application/vnd.rar", epub: "application/epub+zip", wasm: "application/wasm",
	doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	json: "application/json", csv: "text/csv", xml: "application/xml", html: "text/html", htm: "text/html", ics: "text/calendar",
	mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac",
	mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
};

export function mimeForPath(name: string): string {
	const extension = extensionOf(name);
	return COMMON_MIME[extension] ?? (TEXT_EXTENSIONS.has(extension) ? "text/plain" : "application/octet-stream");
}

export const extensionOf = (name: string) => name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
export const isTextMime = (mimeType: string) => mimeType.startsWith("text/") || TEXT_MIME_TYPES.has(mimeType);
