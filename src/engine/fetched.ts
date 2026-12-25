import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { TOOL_PREVIEW_CHARS, type ToolDetails } from "../contracts/tool-details.ts";
import { sized } from "../lib/text.ts";

export const DEFAULT_MAX_CHARS = 20_000;
export const MAX_FETCH_CHARS = 1_000_000;

export const Fetched = obj({
	status: int(),
	statusText: str(),
	url: str(),
	contentType: str(),
	bytes: int(),
	body: opt(str()),
	truncated: opt(bool()),
	savedTo: opt(str()),
});

const text = (value: string) => [{ type: "text" as const, text: value }];

const TEXTUAL = /^text\/|[/+](json|xml)\b|javascript|ecmascript|csv|yaml|toml|x-www-form-urlencoded/i;

function decodeBody(contentType: string, body: Uint8Array): string | undefined {
	if (TEXTUAL.test(contentType)) {
		const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1];
		try {
			return new TextDecoder(charset ?? "utf-8").decode(body);
		} catch {
			return new TextDecoder().decode(body);
		}
	}
	if (contentType) return undefined;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(body);
	} catch {
		return undefined;
	}
}

type Response = { status: number; statusText: string; url: string; contentType: string } & ({ body: Uint8Array } | { savedTo: string; bytes: number });

/** The tool result for a response to a request for `url`; `hint` goes before the body, which can be long. */
export function fetched(response: Response, { url, maxChars, hint }: { url: string; maxChars?: number | undefined; hint?: string | undefined }) {
	const { status, statusText, contentType } = response;
	const bytes = "body" in response ? response.body.length : response.bytes;
	const summary = { status, statusText, url: response.url, contentType, bytes };
	const head = [`HTTP ${status} ${statusText}`.trim(), contentType || "no content type", `${bytes} bytes`];
	if (response.url !== url) head.push(`from ${response.url}`);
	const line = head.join(" · ");
	const top = hint ? `${line}\n${hint}` : line;
	const details = (preview: string): ToolDetails => ({
		kind: "fetch", http: { status, bytes }, headline: line,
		preview: preview.length > TOOL_PREVIEW_CHARS ? `${preview.slice(0, TOOL_PREVIEW_CHARS)}\n…` : preview,
	});

	if (!("body" in response)) {
		const note = `Saved the body to ${response.savedTo}.`;
		return { output: text(`${top}\n${note}`), structuredOutput: { ...summary, savedTo: response.savedTo }, details: details(note) };
	}
	const decoded = decodeBody(contentType, response.body);
	if (decoded === undefined) {
		const note = "A binary body, not shown: pass saveTo to keep it as a file.";
		return { output: text(`${top}\n${note}`), structuredOutput: summary, details: details(note) };
	}
	const max = sized(maxChars, DEFAULT_MAX_CHARS, MAX_FETCH_CHARS);
	const truncated = decoded.length > max;
	const shown = truncated ? decoded.slice(0, max) : decoded;
	const note = truncated
		? `\n\n[The body is cut at ${max} of ${decoded.length} characters: pass saveTo to keep all of it as a file, or a larger maxChars.]`
		: "";
	return { output: text(`${top}\n\n${shown}${note}`), structuredOutput: { ...summary, body: shown, truncated }, details: details(shown + note) };
}
