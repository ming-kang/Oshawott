import { defineTool } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { formatBytes } from "../../lib/bytes.ts";
import { MAX_WHOLE_FILE_BYTES } from "../../lib/file-limits.ts";
import { sized } from "../../lib/text.ts";
import { chatFiles } from "../workspace/chat-files.ts";
import type { PdfReader } from "./reader.ts";

const DEFAULT_CHARS = 30_000;
const MAX_CHARS = 100_000;

export const pdfTool = (readPdf: PdfReader) => defineTool({
	name: "read_pdf",
	description:
		"Read the text of a PDF file, page by page, from a given page until maxChars is reached. For a PDF on the web, save it first with " +
		"saveTo of fetch, or of page_fetch if it needs the user's login. Pages that are only images, such as scans, have no text.",
	parameters: obj({
		path: str({ description: "PDF file (relative or absolute)." }),
		page: opt(int({ minimum: 1, description: "Page to start at, default 1." })),
		maxChars: opt(int({ description: `Default ${DEFAULT_CHARS.toLocaleString("en-US")}, at most ${MAX_CHARS.toLocaleString("en-US")}.` })),
	}),
	structuredOutputSchema: obj({ pages: int(), read: arr(obj({ page: int(), text: str(), truncated: opt(bool()) })), nextPage: opt(int()) }),
	replay: "safe",
	execute: async (args, api, context) => {
		const { blob, info: { size } } = getOrThrow(await chatFiles(api).openContent(args.path, context));
		if (size > MAX_WHOLE_FILE_BYTES) throw new Error(`This PDF is ${formatBytes(size)}; at most ${formatBytes(MAX_WHOLE_FILE_BYTES)} can be read.`);
		const data = new Uint8Array(await blob.arrayBuffer());
		const result = await readPdf({ data, from: args.page ?? 1, maxChars: sized(args.maxChars, DEFAULT_CHARS, MAX_CHARS) }, context.abortSignal);
		const { pages, read, nextPage } = result;
		const lines = read.map(({ page, text, truncated }) =>
			`--- Page ${page} of ${pages} ---\n${text || "(no text)"}${truncated ? "\n[This page has more text: pass a larger maxChars.]" : ""}`);
		if (nextPage !== undefined) lines.push(`[Go on with page: ${nextPage}.]`);
		if (read.every(({ text }) => !text)) lines.push("[These pages have no text layer: they are most likely scans, which this tool cannot read.]");
		return { output: [{ type: "text" as const, text: lines.join("\n\n") }], structuredOutput: result };
	},
});
