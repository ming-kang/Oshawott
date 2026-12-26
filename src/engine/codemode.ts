import { defineExtension, type Extension, section } from "@earendil-works/pi-durable";
import type { CodemodeGlobal } from "@earendil-works/pi-durable/codemode";
import { sleep } from "../lib/time.ts";
import {
	type CodemodeRemote,
	type CodemodeRemoteMessage,
	type CodemodeRemoteReply,
	type CodemodeRemoteRequest,
	RemoteCodemodeSandbox,
} from "@earendil-works/pi-codemode/portable";

export type ToWorker =
	| { readonly type: "execute"; readonly request: CodemodeRemoteRequest; readonly wasm?: WebAssembly.Module }
	| { readonly type: "reply"; readonly id: number; readonly reply: CodemodeRemoteReply };
export type FromWorker =
	| { readonly type: "exchange"; readonly id: number; readonly messages: CodemodeRemoteMessage[] }
	| { readonly type: "done" };

let compiled: Promise<WebAssembly.Module> | undefined;

function compileWasm(url: URL): Promise<WebAssembly.Module> {
	compiled ??= WebAssembly.compileStreaming(fetch(url)).catch((error: unknown) => {
		compiled = undefined;
		throw error;
	});
	return compiled;
}

function workerRemote(url: URL): CodemodeRemote {
	const wasmUrl = new URL("quickjs.wasm", url);
	return {
		execute(request, exchange) {
			return new Promise<void>((resolve, reject) => {
				const worker = new Worker(url, { type: "module" });
				const finish = (error?: unknown) => {
					worker.terminate();
					if (error === undefined) resolve();
					else reject(error);
				};
				worker.onerror = (event) => finish(new Error(event.message || "code mode worker failed"));
				worker.onmessage = async ({ data }: MessageEvent<FromWorker>) => {
					if (data.type === "done") return finish();
					try {
						const reply = await exchange(data.messages);
						worker.postMessage({ type: "reply", id: data.id, reply } satisfies ToWorker);
						if (reply?.type === "stop") finish();
					} catch (error) {
						finish(error);
					}
				};
				void compileWasm(wasmUrl).then(
					(wasm) => worker.postMessage({ type: "execute", request, wasm } satisfies ToWorker),
					() => worker.postMessage({ type: "execute", request } satisfies ToWorker),
				);
			});
		},
	};
}

export function workerCodemodeSandbox(workerUrl: URL) {
	return new RemoteCodemodeSandbox({ remote: () => workerRemote(workerUrl), timeoutMs: 120_000 });
}

export const MAX_SCRIPT_SLEEP_MS = 30_000;

/** A journaled pause for scripts, where timers do not exist. */
export const sleepGlobal: CodemodeGlobal = {
	name: "sleep",
	execute: async (args, _api, context) => {
		if (typeof args !== "number" || !Number.isInteger(args) || args < 0 || args > MAX_SCRIPT_SLEEP_MS) {
			throw new Error(`sleep(ms) takes whole milliseconds from 0 to ${MAX_SCRIPT_SLEEP_MS}.`);
		}
		await sleep(args, context.abortSignal);
		return undefined;
	},
};

/** Custom globals are not rendered into pi-durable's codemode section, so name them for scripts explicitly. */
export function scriptRuntimeExtension(): Extension {
	return defineExtension({
		name: "oshawott.script-runtime",
		sections: [section("script-runtime", () =>
			"In codemode scripts there are no timers (setTimeout is undefined): `await sleep(ms)` (whole milliseconds, up to 30,000) pauses, and counts toward the script's time limit (120 s unless `timeout_ms` in `@options` sets another). " +
			"After tab_open or an action, prefer `await tools.page_wait({ selector, tabId, timeoutMs })` over a fixed sleep and check the returned `ok`.",
		{ tag: false })],
	});
}
