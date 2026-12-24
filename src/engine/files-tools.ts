import { defineExtension, defineTool, type Extension, section, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { arr, bool, int, map, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { TOOL_PREVIEW_CHARS, type ToolDetails } from "../contracts/tool-details.ts";
import { readBody } from "../lib/bytes.ts";
import type { Context } from "../lib/chord.ts";
import { MAX_FETCH_PREVIEW_BYTES } from "../lib/file-limits.ts";
import { sized } from "../lib/text.ts";
import { approval, withdrawApproval } from "./approvals.ts";
import { forgiving } from "./forgiving.ts";
import { DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS } from "./shell/shell.ts";
import { chatFiles } from "./workspace/chat-files.ts";

const STALLED_MS = 60_000;
const DEFAULT_MAX_CHARS = 20_000;
const MAX_LISTED = 1_000;
const MAX_FETCH_CHARS = 1_000_000;
export const MAX_READ_BYTES = 1_000_000;
const LONGEST_CHARACTER_BYTES = 4;

const text = (value: string) => [{ type: "text" as const, text: value }];

const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).length;

const lsTool = defineTool({
	name: "ls",
	description:
		`List the files and directories below a directory, at any depth, with file sizes; only its top level when there are more than ${MAX_LISTED}. Directories end in /.`,
	parameters: obj({ path: opt(str({ description: "Directory to list (relative or absolute); default the working directory." })) }),
	structuredOutputSchema: arr(obj({ path: str(), kind: oneOf(["file", "directory"]), size: int() })),
	replay: "safe",
	execute: async (args, api, context) => {
		const env = chatFiles(api);
		const root = getOrThrow(await env.absolutePath(args.path ?? ".", context));
		const tree = getOrThrow(await env.listTree(root, context));
		const top = tree.length > MAX_LISTED ? tree.filter((entry) => !entry.path.includes("/")) : tree;
		const listed = top.slice(0, MAX_LISTED).map(({ path, kind, size }) => ({ path, kind, size }));
		const lines = listed.map((entry) => (entry.kind === "directory" ? `${entry.path}/` : `${entry.path}  (${entry.size} bytes)`));
		const limit = listed.length < tree.length ? listed.length : undefined;
		if (limit) lines.push(`[${limit} of the ${tree.length} entries below ${root}: list a directory to see what is in it.]`);
		return { output: text(lines.length ? lines.join("\n") : `${root} is empty.`), structuredOutput: listed,
			details: { kind: "ls", root, entries: listed, ...(limit === undefined ? {} : { limit }) } satisfies ToolDetails };
	},
});

const write = createWriteTool();
const writeTool = {
	...write,
	execute: async (...args: Parameters<typeof write.execute>) => {
		const result = await write.execute(...args);
		if (result.kind !== undefined) return result;
		return { ...result, details: { kind: "write", bytes: byteLength(args[0].content) } satisfies ToolDetails };
	},
};

const bash = createBashTool();
const bashTool = {
	...bash,
	description:
		"Run a Bash command on the files. It starts in /workspace; nothing but files is kept between calls. " +
		"There is no network (use fetch) and no python, node or git; besides the usual Unix commands there are rg, jq, awk, sed, diff, patch, tar, gzip, zip, unzip, bc. " +
		"For a file over 64 MiB start the pipe with `cat FILE |`; head, tail and wc take one of any size. " +
		"Returns stdout and stderr together, their end when they are long, with the path of a file that has all of it.",
	parameters: obj({
		command: str({ description: "Bash command to run." }),
		timeout: opt(num({ description: `Seconds, default ${DEFAULT_TIMEOUT_SECONDS}, at most ${MAX_TIMEOUT_SECONDS}.` })),
	}),
	// The timeout is always passed on, for the error that names it.
	execute: (args: { command: string; timeout?: number }, api: ToolExecutionApi, context: Context) =>
		bash.execute({ ...args, timeout: Math.min(args.timeout ?? DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS) }, api, context),
};

function decodeChunk(bytes: Uint8Array, encoding: string, { first, last }: { first: boolean; last: boolean }): { text: string; bytes: number } {
	for (let cut = 0; ; cut++) {
		try {
			const length = bytes.length - cut;
			return { text: new TextDecoder(encoding, { fatal: true, ignoreBOM: !first }).decode(bytes.subarray(0, length)), bytes: length };
		} catch (error) {
			if (error instanceof RangeError) throw error;
			if (last || cut + 1 >= Math.min(LONGEST_CHARACTER_BYTES, bytes.length)) {
				throw new Error(`This chunk is not valid ${encoding}: pass the file's encoding, and as offset only 0 or a nextOffset.`, { cause: error });
			}
		}
	}
}

const readTextTool = defineTool({
	name: "read_text",
	description: "Read a file of any size for a code mode program, including huge single lines, in chunks that end between characters. " +
		"Start at offset 0 and go on at nextOffset until eof; offsets count bytes. Default encoding UTF-8; a leading BOM is stripped.",
	parameters: obj({
		path: str({ description: "File path, relative or absolute." }),
		offset: opt(int({ minimum: 0, description: "Byte offset, default 0: 0 or an earlier nextOffset." })),
		limit: opt(int({ description: "Bytes per chunk, default and at most 1,000,000." })),
		encoding: opt(str({ description: "TextDecoder encoding label, default utf-8." })),
	}),
	structuredOutputSchema: obj({ text: str(), offset: int(), nextOffset: int(), totalBytes: int(), eof: bool() }),
	callers: ["tools"],
	replay: "safe",
	execute: async (args, api, context) => {
		const { blob, info: { size } } = getOrThrow(await chatFiles(api).openContent(args.path, context));
		const start = Math.min(args.offset ?? 0, size);
		const end = Math.min(start + Math.max(sized(args.limit, MAX_READ_BYTES, MAX_READ_BYTES), LONGEST_CHARACTER_BYTES), size);
		const chunk = decodeChunk(new Uint8Array(await blob.slice(start, end).arrayBuffer()), args.encoding ?? "utf-8", { first: start === 0, last: end === size });
		const nextOffset = start + chunk.bytes;
		return {
			output: text(`Read bytes ${start} to ${nextOffset} of ${size} from ${args.path}.`),
			structuredOutput: { text: chunk.text, offset: start, nextOffset, totalBytes: size, eof: nextOffset === size },
		};
	},
});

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

export function redirectGuesses(url: URL): string[] {
	const guesses = new Set<string>();
	const named = /[a-z]/i.test(url.hostname) && url.hostname.includes(".");
	const hosts = [url.hostname, ...(!named ? [] : [url.hostname.startsWith("www.") ? url.hostname.slice(4) : `www.${url.hostname}`])];
	const paths = [url.pathname, url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : `${url.pathname}/`].filter(Boolean);
	for (const protocol of url.protocol === "http:" ? ["https:", "http:"] : ["https:"]) {
		for (const hostname of hosts) {
			for (const pathname of paths) {
				const guess = new URL(url.href);
				if (protocol !== url.protocol) guess.port = "";
				guess.protocol = protocol;
				guess.hostname = hostname;
				guess.pathname = pathname;
				guesses.add(guess.href);
			}
		}
	}
	guesses.delete(url.href);
	return [...guesses];
}

async function openResponse(url: URL, guess: boolean, attempt: (href: string) => Promise<Response>): Promise<Response> {
	let failure: unknown;
	for (const href of [url.href, ...(guess ? redirectGuesses(url).slice(0, 3) : [])]) {
		try {
			const response = await attempt(href);
			if (![301, 302, 303, 307, 308].includes(response.status) && (href === url.href || response.ok)) return response;
			failure ??= new TypeError("redirected");
		} catch (error) {
			if ((error as Error)?.name !== "TypeError") throw error;
			failure ??= error;
		}
	}
	throw new Error(`Could not fetch ${url.host}: ${(failure as Error).message}. Only redirects to the https or www form of the same address are followed; request the final URL directly, or open it with tab_open.`, { cause: failure });
}

/** Aborts once nothing arrives for a while, however long the whole transfer takes. */
function stallTimer(host: string) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const restart = () => {
		clearTimeout(timer);
		timer = setTimeout(() => controller.abort(new Error(`${host} sent nothing for ${STALLED_MS / 1000} s.`)), STALLED_MS);
	};
	restart();
	return {
		signal: controller.signal,
		watch: () => new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
			transform(chunk, stream) {
				restart();
				stream.enqueue(chunk);
			},
		}),
		stop: () => clearTimeout(timer),
	};
}

interface FilesToolsOptions {
	readonly fetch: typeof fetch;
	readonly confirmActions?: () => boolean;
}

function fetchTool({ fetch: request, confirmActions }: FilesToolsOptions) {
	return defineTool({
		name: "fetch",
		description:
			"Request a URL over HTTP(S), without the user's cookies or logins. Returns the status and the body as text, " +
			`at most maxChars characters (default ${DEFAULT_MAX_CHARS}); with saveTo, saves the whole body, of any type and size, ` +
			"to that file instead. A GET that is redirected to the https or www " +
			"form of the same address is followed; any other redirect is refused: request the final URL directly.",
		parameters: obj({
			url: str({ description: "An http or https URL." }),
			method: opt({ type: "string", ...oneOf(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]) }),
			headers: opt(map(str())),
			body: opt(str({ description: "Request body, as text." })),
			saveTo: opt(str({ description: "File to save the whole response body to (relative or absolute)." })),
			maxChars: opt(int({ description: "At most 1,000,000." })),
		}),
		structuredOutputSchema: obj({
			status: int(),
			statusText: str(),
			url: str(),
			contentType: str(),
			bytes: int(),
			body: opt(str()),
			truncated: opt(bool()),
			savedTo: opt(str()),
		}),
		replay: "unsafe",
		prepareArguments: (args) => {
			const { method } = args as { method?: unknown };
			return (typeof method === "string" ? { ...args as object, method: method.toUpperCase() } : args) as never;
		},
		cancel: withdrawApproval,
		execute: async (args, api, context) => {
			let url: URL;
			try {
				url = new URL(args.url);
			} catch {
				throw new Error(`Not a URL: ${args.url}`);
			}
			if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https URLs can be fetched.");
			const method = args.method ?? "GET";
			if (method !== "GET" && method !== "HEAD") {
				const park = await approval(api, confirmActions?.() === true, { tool: "fetch", target: `${method} ${url.href}`, site: url.host, origin: url.origin }, context);
				if (park) return park;
			}
			const stall = stallTimer(url.host);
			const signal = AbortSignal.any([stall.signal, ...(context.abortSignal ? [context.abortSignal] : [])]);
			const receive = async (response: Response) => {
				const received = method === "HEAD" ? null : response.body?.pipeThrough(stall.watch()) ?? null;
				if (args.saveTo === undefined) {
					const body = await readBody(new Response(received), MAX_FETCH_PREVIEW_BYTES);
					return { body, size: body.length };
				}
				const { path, size } = getOrThrow(await chatFiles(api).save(args.saveTo, received ?? new Uint8Array(), context));
				return { savedTo: path, size };
			};
			const { response, received } = await openResponse(url, method === "GET" || method === "HEAD", (href) => request(href, {
				method,
				...(args.headers ? { headers: args.headers } : {}),
				...(args.body !== undefined && method !== "GET" && method !== "HEAD" ? { body: args.body } : {}),
				credentials: "omit",
				cache: "no-store",
				// A browser cannot inspect an opaque manual redirect before following it.
				redirect: "error",
				referrerPolicy: "no-referrer",
				signal,
			})).then(async (response) => ({ response, received: await receive(response) })).finally(stall.stop);
			const contentType = response.headers.get("content-type") ?? "";
			const summary = {
				status: response.status,
				statusText: response.statusText,
				url: response.url || url.href,
				contentType,
				bytes: received.size,
			};
			const head = [`HTTP ${response.status} ${response.statusText}`.trim(), contentType || "no content type", `${received.size} bytes`];
			if (summary.url !== url.href) head.push(`from ${summary.url}`);
			const line = head.join(" · ");
			const details = (preview: string): ToolDetails => ({
				kind: "fetch", http: { status: summary.status, bytes: summary.bytes }, headline: line,
				preview: preview.length > TOOL_PREVIEW_CHARS ? `${preview.slice(0, TOOL_PREVIEW_CHARS)}\n…` : preview,
			});

			if (!received.body) {
				const note = `Saved the body to ${received.savedTo}.`;
				return { output: text(`${line}\n${note}`), structuredOutput: { ...summary, savedTo: received.savedTo }, details: details(note) };
			}
			const decoded = decodeBody(contentType, received.body);
			if (decoded === undefined) {
				const note = "A binary body, not shown: pass saveTo to keep it as a file.";
				return { output: text(`${line}\n${note}`), structuredOutput: summary, details: details(note) };
			}
			const max = sized(args.maxChars, DEFAULT_MAX_CHARS, MAX_FETCH_CHARS);
			const truncated = decoded.length > max;
			const shown = truncated ? decoded.slice(0, max) : decoded;
			const note = truncated
				? `\n\n[The body is cut at ${max} of ${decoded.length} characters: pass saveTo to keep all of it as a file, or a larger maxChars.]`
				: "";
			return { output: text(`${line}\n\n${shown}${note}`), structuredOutput: { ...summary, body: shown, truncated }, details: details(shown + note) };
		},
	});
}

export function filesExtension(options: FilesToolsOptions): Extension {
	return defineExtension({
		name: "oshawott.files",
		sections: [
			section(
				"files",
				() =>
					"The working directory is /workspace: files all chats and the user share, which the user manages in the panel's Workspace tab. " +
					"What is deleted from it the user can restore for 7 days; a file last changed by someone else must be read before it is overwritten. " +
					"The user's attachments of this chat are in /attachments and arrive with <attachment> metadata; read their bytes from the given path instead of asking for their contents. " +
					"/tmp is this chat's scratch space, deleted with the chat. " +
					"In a user message, `@path` or `@\"path with spaces\"` names a file or folder relative to /workspace.\n" +
					"Use read, write and edit to look at and change single files; bash to search, transform, count, pack or unpack files, also very large ones; " +
					"and a codemode script for JavaScript and for calling other tools, as in `await tools.read({ path })`. " +
					"There, `tools.read_text({ path, offset, limit })` gives complete text, including huge single-line JSON: offsets count bytes; concatenate its text chunks until eof. " +
					"Use fetch for public pages, files and APIs that need no login (saveTo keeps a whole download as a file; for several URLs at once, Promise.allSettled " +
					"in a codemode script keeps one failure from losing the rest). " +
					"When your answer presents a file, link it as [name](</workspace/path>): the user can preview and download it from that link.",
				{ tag: false },
			),
		],
		tools: [createReadTool(), writeTool, createEditTool(), forgiving(bashTool), forgiving(lsTool), forgiving(readTextTool), forgiving(fetchTool(options))],
	});
}
