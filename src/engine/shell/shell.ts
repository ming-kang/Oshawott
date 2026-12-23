import {
	err, ExecutionError, FileError, type FileErrorCode, getOrThrow, ok, type Result, type ShellExecOptions, type ShellExecResult, StreamDecoder,
} from "@earendil-works/pi-durable/env";
import { type Context, withoutAbortSignal } from "../../lib/chord.ts";
import { blobPart, formatBytes } from "../../lib/bytes.ts";
import type { ChatFiles, Shell } from "../workspace/chat-files.ts";
import type { ShellFiles } from "./file-system.ts";
import type { BashHooks, BashRequest, BashResult, OutputStream } from "./run.ts";

export const DEFAULT_TIMEOUT_SECONDS = 120;
export const MAX_TIMEOUT_SECONDS = 600;
const GRACE_MS = 5_000;
const ABORT_GRACE_MS = 1_000;

export type BashRunner = (request: BashRequest, files: ShellFiles, hooks: BashHooks) => Promise<BashResult>;

export type FileCall = { [Method in keyof ShellFiles]: { readonly method: Method; readonly args: Parameters<ShellFiles[Method]> } }[keyof ShellFiles];
export type FileReply =
	| { readonly value: unknown }
	| { readonly error: { readonly code: FileErrorCode; readonly message: string; readonly path?: string } };
export type ToWorker =
	| { readonly type: "run"; readonly request: BashRequest; readonly wasm: WebAssembly.Module }
	| { readonly type: "reply"; readonly id: number; readonly reply: FileReply }
	| { readonly type: "abort" };
export type FromWorker =
	| { readonly type: "call"; readonly id: number; readonly call: FileCall }
	| { readonly type: "output"; readonly stream: OutputStream; readonly bytes: Uint8Array }
	| { readonly type: "done"; readonly result: BashResult };

function shellFiles(files: ChatFiles, context: Context): ShellFiles {
	// Output of commands that had finished is still written after an abort.
	const unaborted = withoutAbortSignal(context);
	return {
		stat: async (path) => getOrThrow(await files.fileInfo(path, context)) as Awaited<ReturnType<ShellFiles["stat"]>>,
		list: async (path) => getOrThrow(await files.listDir(path, context)) as Awaited<ReturnType<ShellFiles["list"]>>,
		open: async (path, maxBytes = Infinity) => {
			const { size } = getOrThrow(await files.fileInfo(path, context));
			if (size > maxBytes) {
				throw new FileError("invalid", `the file is ${formatBytes(size)}, more than the ${formatBytes(maxBytes)} this can load at once. ` +
					"Pipe it with `cat FILE | …`: grep and most others then take up to 100 MB, awk much more; " +
					"`head`, `tail` and `wc` take a FILE of any size. Or use tools.read_text in a codemode script");
			}
			return getOrThrow(await files.openContent(path, context)).blob;
		},
		write: async (path, bytes) => getOrThrow(await files.writeFile(path, bytes, context)),
		append: async (path, bytes) => getOrThrow(await files.appendFile(path, bytes, unaborted)),
		mkdir: async (path, recursive) => getOrThrow(await files.createDir(path, { recursive }, context)),
		remove: async (path, recursive) => getOrThrow(await files.remove(path, { recursive }, context)),
		rename: async (from, to) => getOrThrow(await files.renameFile(from, to, context)),
		copy: async (from, to) => getOrThrow(await files.copyFile(from, to, context)),
	};
}

async function answer(files: ShellFiles, { method, args }: FileCall): Promise<FileReply> {
	try {
		return { value: await (files[method] as (...args: unknown[]) => Promise<unknown>)(...args) };
	} catch (error) {
		// A structured clone of an error has no `code`.
		const { code, message, path } = error instanceof FileError ? error : new FileError("unknown", String(error));
		return { error: { code, message, path } };
	}
}

let compiled: Promise<WebAssembly.Module> | undefined;

function compileWasm(url: URL): Promise<WebAssembly.Module> {
	compiled ??= WebAssembly.compileStreaming(fetch(url)).catch((error: unknown) => {
		compiled = undefined;
		throw error;
	});
	return compiled;
}

/** A Worker for each command: running out of memory ruins an instance, and only termination stops one that is busy. */
export function workerRunner(url: URL): BashRunner {
	return async (request, files, { output, signal }) => {
		const wasm = await compileWasm(new URL("bashkit.wasm", url));
		return new Promise<BashResult>((resolve, reject) => {
			if (signal?.aborted) return resolve({ failure: "aborted", message: "Command aborted" });
			const worker = new Worker(url, { type: "module" });
			const post = (message: ToWorker) => worker.postMessage(message);
			const stop = () => {
				worker.terminate();
				clearTimeout(timer);
				signal?.removeEventListener("abort", abort);
			};
			const finish = (result: BashResult) => {
				stop();
				resolve(result);
			};
			let timer = setTimeout(() => finish({ failure: "timeout", message: "Command timed out" }), request.timeoutMs + GRACE_MS);
			const abort = () => {
				clearTimeout(timer);
				timer = setTimeout(() => finish({ failure: "aborted", message: "Command aborted" }), ABORT_GRACE_MS);
				post({ type: "abort" });
			};
			signal?.addEventListener("abort", abort, { once: true });
			worker.onerror = (event) => {
				stop();
				reject(new Error(event.message || "The shell's worker failed"));
			};
			worker.onmessage = async ({ data }: MessageEvent<FromWorker>) => {
				if (data.type === "output") output(data.stream, data.bytes);
				else if (data.type === "done") finish(data.result);
				else post({ type: "reply", id: data.id, reply: await answer(files, data.call) });
			};
			post({ type: "run", request, wasm });
		});
	};
}

/** Everything a command printed, for the file that keeps it once it is too much to show. */
class Transcript {
	readonly #limits: ShellExecOptions["spill"];
	readonly #encoder = new TextEncoder();
	readonly #parts: BlobPart[] = [];
	#bytes = 0;
	#newlines = 0;
	#openLine = false;

	constructor(limits: ShellExecOptions["spill"]) {
		this.#limits = limits;
	}

	add(raw: Uint8Array, text: string) {
		if (!this.#limits) return;
		this.#parts.push(blobPart(raw));
		if (!text) return;
		this.#bytes += this.#encoder.encode(text).length;
		this.#newlines += text.split("\n").length - 1;
		this.#openLine = !text.endsWith("\n");
	}

	async save(files: ChatFiles, context: Context): Promise<string | undefined> {
		if (!this.#limits || (this.#bytes <= this.#limits.afterBytes && this.#newlines + Number(this.#openLine) <= this.#limits.afterLines)) return undefined;
		const path = getOrThrow(await files.createTempFile({ prefix: "bash-", suffix: ".log" }, context));
		getOrThrow(await files.save(path, new Blob(this.#parts), context));
		return path;
	}
}

const fail = (error: ExecutionError): Result<ShellExecResult, ExecutionError> => err(error);

export function createShell(run: BashRunner): Shell {
	return {
		async exec(files, command, options = {}, context) {
			if (typeof command !== "string") return fail(new ExecutionError("shell_unavailable", "This shell takes a command only as one string."));
			const aborted = () => fail(new ExecutionError("aborted", "Command aborted"));
			if (context.abortSignal?.aborted) return aborted();
			const decoders = { stdout: new StreamDecoder(), stderr: new StreamDecoder() };
			const transcript = new Transcript(options.spill);
			const deliver = (stream: OutputStream, raw?: Uint8Array) => {
				const text = decoders[stream].decode(raw);
				transcript.add(raw ?? new Uint8Array(), text);
				if (text) options.onOutput?.(text, context, { stream });
			};
			try {
				const result = await run({
					command,
					cwd: options.cwd ?? files.cwd,
					env: { HOME: files.cwd, TMPDIR: "/tmp", ...options.env },
					timeoutMs: Math.min(options.timeout ?? DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS) * 1000,
				}, shellFiles(files, context), { output: deliver, signal: context.abortSignal });
				if (context.abortSignal?.aborted) return aborted();
				deliver("stdout");
				deliver("stderr");
				const spillPath = await transcript.save(files, context);
				if ("exitCode" in result) return ok({ exitCode: result.exitCode, spillPath });
				return fail(Object.assign(new ExecutionError(result.failure, result.message), { spillPath }));
			} catch (error) {
				if (context.abortSignal?.aborted) return aborted();
				return fail(new ExecutionError("unknown", `The shell failed: ${error instanceof Error ? error.message : String(error)}`));
			}
		},
	};
}
