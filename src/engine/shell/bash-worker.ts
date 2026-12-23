import { FileError } from "@earendil-works/pi-durable/env";
import { initBashkit } from "@everruns/bashkit-wasm";
import type { ShellFiles } from "./file-system.ts";
import { type BashResult, runBash } from "./run.ts";
import type { FileCall, FileReply, FromWorker, ToWorker } from "./shell.ts";

/** Typed without the webworker lib, which conflicts with the DOM one. */
const scope = self as unknown as {
	postMessage(message: FromWorker, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
};
const pending = new Map<number, (reply: FileReply) => void>();
let next = 0;

/** A view of a larger buffer is copied instead. */
const ownedBuffers = (values: readonly unknown[]): Transferable[] =>
	values.flatMap((value) => (value instanceof Uint8Array && value.byteLength === value.buffer.byteLength ? [value.buffer as ArrayBuffer] : []));

async function call(call: FileCall): Promise<unknown> {
	const reply = await new Promise<FileReply>((resolve) => {
		const id = next++;
		pending.set(id, resolve);
		scope.postMessage({ type: "call", id, call }, ownedBuffers(call.args));
	});
	if ("value" in reply) return reply.value;
	throw new FileError(reply.error.code, reply.error.message, reply.error.path);
}

const files = new Proxy({}, {
	get: (_target, method) => (...args: unknown[]) => call({ method, args } as unknown as FileCall),
}) as ShellFiles;

async function run({ request, wasm }: Extract<ToWorker, { type: "run" }>): Promise<BashResult> {
	try {
		await initBashkit(wasm);
		return await runBash(request, files, { output: (stream, bytes) => scope.postMessage({ type: "output", stream, bytes }, ownedBuffers([bytes])) });
	} catch (error) {
		return { failure: "unknown", message: String(error) };
	}
}

scope.onmessage = ({ data }: MessageEvent<ToWorker>) => {
	if (data.type === "run") void run(data).then((result) => scope.postMessage({ type: "done", result }));
	else {
		pending.get(data.id)?.(data.reply);
		pending.delete(data.id);
	}
};
