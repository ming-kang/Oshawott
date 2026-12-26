import type { PdfRequest, PdfText } from "./extract.ts";

const TIMEOUT_MS = 60_000;

export type PdfReader = (request: Omit<PdfRequest, "cMapUrl">, signal?: AbortSignal) => Promise<PdfText>;
export type PdfReply = { readonly text: PdfText } | { readonly error: string };

/** A Worker for each file: only termination stops one that is busy with a file made to keep it so. */
export function workerPdfReader(url: URL): PdfReader {
	return (request, signal) => new Promise((resolve, reject) => {
		signal?.throwIfAborted();
		const worker = new Worker(url, { type: "module" });
		const end = (settle: () => void) => {
			worker.terminate();
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			settle();
		};
		const abort = () => end(() => reject(signal!.reason));
		const timer = setTimeout(() => end(() => reject(new Error(`Reading this PDF took longer than ${TIMEOUT_MS / 1000} s: read fewer characters at a time.`))), TIMEOUT_MS);
		signal?.addEventListener("abort", abort, { once: true });
		worker.onerror = (event) => end(() => reject(new Error(event.message || "The PDF reader failed")));
		worker.onmessage = ({ data }: MessageEvent<PdfReply | object>) => {
			if ("text" in data) end(() => resolve(data.text));
			else if ("error" in data) end(() => reject(new Error(data.error)));
			// Anything else is pdf.js, which greets whoever loads it in a Worker.
		};
		worker.postMessage({ ...request, cMapUrl: new URL("cmaps/", url).href } satisfies PdfRequest, [request.data.buffer]);
	});
}
