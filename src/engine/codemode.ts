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
