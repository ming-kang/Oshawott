import { getMarkdown, type MarkdownToken, type MathOptions, type ParsedNode, parseMarkdownToStructure } from "stream-markdown-parser";

export function safeUrl(value: string): string | undefined {
	const source = value.trim();
	if (/[\u0000-\u0020\u007f-\u009f]/.test(source) || !/^(?:https?:\/\/|mailto:)/i.test(source)) return;
	try {
		const url = new URL(source);
		return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : undefined;
	} catch {
		return;
	}
}

export function safeImageUrl(value: string): string | undefined {
	const url = safeUrl(value);
	return url && /^https?:/i.test(url) ? url : undefined;
}

/** The chat file a link such as `sandbox:/workspace/report.md` names, relative to `/workspace`. */
export function workspacePath(value: string): string | undefined {
	const encoded = /^(?:sandbox:(?:\/\/)?|file:\/\/)?\/workspace\/(.+)$/i.exec(value.trim())?.[1];
	if (!encoded) return;
	let path: string;
	try {
		path = decodeURIComponent(encoded);
	} catch {
		path = encoded;
	}
	if (/[\u0000-\u001f\u007f-\u009f]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) return;
	return path;
}

const validateLink = (url: string) => safeUrl(url) !== undefined || workspacePath(url) !== undefined;
const mathOptions = { strictDelimiters: true, commands: [], escapeExclamation: false } satisfies MathOptions;
const parserOptions = {
	markdownItOptions: { html: false, typographer: false, linkify: true, breaks: true, stream: false, validateLink },
	enableFixIndentedCodeBlock: false,
	mathOptions,
};
const streamingParser = getMarkdown("oshawott", parserOptions);
// Do not let the streaming URL repair rule discard literal source before finalText sees it.
const finalParser = getMarkdown("oshawott-final", parserOptions).disable("fix_link_tokens");

// The default list has every two-letter domain, which turns file names such as report.md and main.py into links.
const LINKED_DOMAINS = ["com", "net", "org", "edu", "gov", "io", "dev", "app", "ai", "cn", "jp", "uk", "de", "fr", "eu"];
for (const parser of [streamingParser, finalParser]) (parser.linkify as { tlds(list: string[]): void }).tlds(LINKED_DOMAINS);

/** The upstream AST recovery still repairs some literal tokens at final EOF (e.g. an unmatched `). */
function finalText(tokens: MarkdownToken[]): MarkdownToken[] {
	let inert = false;
	return tokens.flatMap((token, index): MarkdownToken[] => {
		const previous = tokens[index - 1];
		if (token.type === "link_open" && token.markup === "linkify" && previous?.type === "text" && /\]\($/.test(previous.content ?? "")) {
			inert = true;
			return [];
		}
		if (token.type === "link_close" && inert) {
			inert = false;
			return [];
		}
		if (token.type === "text") return [{ ...token, type: "text_special" }];
		return [token.children ? { ...token, children: finalText(token.children) } : token];
	});
}

/** Later reference/footnote definitions can change earlier nodes. */
export function parseMarkdown(source: string, streaming = false): ParsedNode[] {
	try {
		return parseMarkdownToStructure(source, streaming ? streamingParser : finalParser, {
			final: !streaming, requireClosingStrong: !streaming, streamParse: false,
			validateLink, preTransformTokens: streaming ? undefined : finalText,
		});
	} catch {
		return [{ type: "text", content: source, raw: source }];
	}
}
