import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import type { ToolExecutionApi, ToolExecutionResult, ToolPark } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { extractPdf } from "../src/engine/pdf/extract.ts";
import { filesExtension, MAX_READ_BYTES, redirectGuesses } from "../src/engine/files-tools.ts";
import type { ChatFiles } from "../src/engine/workspace/chat-files.ts";
import { type Context } from "../src/lib/chord.ts";
import { readToolDetails } from "../src/contracts/tool-details.ts";
import { MAX_FETCH_PREVIEW_BYTES } from "../src/lib/file-limits.ts";
import { chatView, openWorkspace } from "./support/files.ts";
import { context } from "./support/world.ts";

type FetchCall = (args: Record<string, unknown>, ctx?: Context) => Promise<ToolExecutionResult | ToolPark>;

async function withFetch(network: typeof fetch, use: (call: FetchCall, files: ChatFiles) => Promise<void>, limit?: number) {
	const files = chatView(await openWorkspace({ limit }));
	const tool = filesExtension({ fetch: network }).tools!.find((tool) => tool.name === "fetch")!;
	const call: FetchCall = (args, ctx = context) => tool.execute(args, { env: files } as unknown as ToolExecutionApi, ctx);
	await use(call, files);
}

function pdfOf(...pages: string[]): Uint8Array {
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] >>`,
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		...pages.flatMap((text, i) => {
			const drawn = text ? `BT /F1 12 Tf 20 100 Td (${text}) Tj ET` : "";
			return [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
				`<< /Length ${drawn.length} >>\nstream\n${drawn}\nendstream`];
		}),
	];
	let file = "%PDF-1.4\n";
	const offsets = objects.map((object, i) => {
		const at = file.length;
		file += `${i + 1} 0 obj\n${object}\nendobj\n`;
		return at;
	});
	const xref = file.length;
	file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
	return new TextEncoder().encode(`${file}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}

test("read_pdf goes through a PDF by pages, and says why it can read nothing", async () => {
	const files = chatView(await openWorkspace());
	const tool = filesExtension({ fetch, readPdf: extractPdf }).tools!.find((tool) => tool.name === "read_pdf")!;
	const read = async (args: Record<string, unknown>) => {
		const { output } = await tool.execute(args, { env: files } as unknown as ToolExecutionApi, context) as ToolExecutionResult;
		return output!.map((part) => (part.type === "text" ? part.text : "")).join("");
	};
	for (const [name, bytes] of [["a.pdf", pdfOf("First words", "Second words", "Third")], ["scan.pdf", pdfOf("")], ["b.pdf", new TextEncoder().encode("<html>")]] as const) {
		getOrThrow(await files.writeFile(name, bytes, context));
	}
	const begun = await read({ path: "a.pdf", maxChars: 20 });
	assert.match(begun, /Page 1 of 3 ---\nFirst words/);
	assert.doesNotMatch(begun, /Second/);
	assert.match(begun, /page: 2/);
	assert.match(await read({ path: "a.pdf", page: 2 }), /Second words[^]*Page 3 of 3 ---\nThird$/);
	assert.match(await read({ path: "scan.pdf" }), /no text layer/);
	await assert.rejects(read({ path: "b.pdf" }), /not a PDF/);
	await assert.rejects(read({ path: "a.pdf", page: 9 }), /has 3/);
});

const valueOf = (result: ToolExecutionResult | ToolPark) => result.structuredOutput as { bytes: number; body?: string; truncated?: boolean; savedTo?: string };

test("fetch refuses invalid schemes before requesting or writing", async () => {
	let requests = 0;
	await withFetch(async () => { requests++; return new Response("never"); }, async (call, files) => {
		await assert.rejects(call({ url: "file:///private.txt", saveTo: "private.txt" }), /Only http and https/);
		await assert.rejects(call({ url: "not a URL", saveTo: "private.txt" }), /Not a URL/);
		assert.equal(requests, 0);
		assert.equal(getOrThrow(await files.exists("private.txt", context)), false);
	});
});

test("fetch truncates text, preserves binary bytes on disk, and sets safe request options", async () => {
	const requests: RequestInit[] = [];
	await withFetch(async (input, init) => {
		requests.push(init!);
		if (String(input).endsWith("/binary")) return new Response(new Uint8Array([0, 255, 128, 1]), { headers: { "content-type": "application/octet-stream" } });
		if (String(input).endsWith("/latin")) return new Response(new Uint8Array([233]), { headers: { "content-type": "text/plain; charset=iso-8859-1" } });
		return new Response('{"items":[1,2,3]}', { headers: { "content-type": "application/json" } });
	}, async (call, files) => {
		const preview = await call({ url: "https://data.example/text", maxChars: 5 });
		assert.deepEqual(valueOf(preview), {
			status: 200, statusText: "", url: "https://data.example/text", contentType: "application/json", bytes: 17, body: '{"ite', truncated: true,
		});
		const savedResult = await call({ url: "https://data.example/binary", saveTo: "nested/data.bin", method: "POST", body: "input" });
		const saved = valueOf(savedResult);
		assert.equal(saved.savedTo, "/workspace/nested/data.bin");
		assert.equal(saved.body, undefined);
		assert.deepEqual(getOrThrow(await files.readBinaryFile("nested/data.bin", context)), new Uint8Array([0, 255, 128, 1]));
		const binary = await call({ url: "https://data.example/binary" });
		assert.equal(valueOf(binary).body, undefined);
		const latin = await call({ url: "https://data.example/latin" });
		assert.equal(valueOf(latin).body, "é");
		const head = await call({ url: "https://data.example/text", method: "HEAD", body: "ignored" });
		assert.equal(valueOf(head).bytes, 0);
		assert.equal(requests[1]?.body, "input");
		assert.equal(requests.at(-1)?.body, undefined);
		for (const request of requests) {
			assert.equal(request.credentials, "omit");
			assert.equal(request.referrerPolicy, "no-referrer");
			assert.equal(request.cache, "no-store");
			assert.equal(request.redirect, "error");
			assert.ok(request.signal instanceof AbortSignal);
		}
	});
});

test("fetch records HTTP UI details for non-2xx responses without changing the model output", async () => {
	await withFetch(async () => new Response("gone", { status: 404, statusText: "Not Found", headers: { "content-type": "text/plain" } }), async (call) => {
		const result = await call({ url: "https://data.example/missing" });
		assert.notEqual(result.isError, true);
		assert.deepEqual(readToolDetails(result.details, "fetch"), {
			kind: "fetch", http: { status: 404, bytes: 4 }, headline: "HTTP 404 Not Found · text/plain · 4 bytes", preview: "gone",
		});
		assert.deepEqual(result.output, [{ type: "text", text: "HTTP 404 Not Found · text/plain · 4 bytes\n\ngone" }]);
	});
});

test("fetch saves a body of any size as it arrives, and cancels one that does not fit anywhere", async () => {
	let cancelled = 0;
	const bodyOf = (chunks: number) => new Response(new ReadableStream<Uint8Array>({
		pull(controller) {
			if (chunks-- > 0) controller.enqueue(new Uint8Array(1024 * 1024));
			else controller.close();
		},
		cancel() { cancelled++; },
	}));
	const megabytes = MAX_FETCH_PREVIEW_BYTES / 1024 / 1024;
	await withFetch(async (url) => bodyOf(Number(new URL(String(url)).pathname.slice(1))), async (call, files) => {
		const saved = valueOf(await call({ url: `https://data.example/${megabytes + 1}`, saveTo: "kept.bin" }));
		assert.equal(saved.bytes, MAX_FETCH_PREVIEW_BYTES + 1024 * 1024);
		await assert.rejects(call({ url: `https://data.example/${megabytes + 10}` }), /larger than 20 MiB/);
		assert.equal(cancelled, 1);
		await assert.rejects(call({ url: `https://data.example/${megabytes + 10}`, saveTo: "kept.bin" }), /workspace is full/);
		assert.equal(cancelled, 2);
		assert.equal(getOrThrow(await files.fileInfo("kept.bin", context)).size, saved.bytes);
	}, 2 * MAX_FETCH_PREVIEW_BYTES);
});

test("fetch rejects redirects instead of sending an unchecked request to a different host", async () => {
	let targetRequests = 0;
	const server = createServer((req, res) => {
		if (req.url === "/redirect") {
			res.writeHead(302, { location: `http://localhost:${(server.address() as { port: number }).port}/target` }).end();
		} else if (req.url === "/target") {
			targetRequests++;
			res.end("must not be reached");
		} else res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await withFetch(fetch, async (call) => {
			const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/redirect`;
			await assert.rejects(call({ url }), /Only redirects to the https or www form/);
			assert.equal(targetRequests, 0);
		});
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	}
});

test("fetch reports network failures as unreachable without double punctuation or blaming redirects alone", async () => {
	const requested: string[] = [];
	await withFetch(async (input) => { requested.push(String(input)); throw new TypeError("NetworkError when attempting to fetch resource."); }, async (call) => {
		await assert.rejects(call({ url: "https://lh3.googleusercontent.com/img?sig=secret" }), (error: Error) => {
			assert.match(error.message, /NetworkError when attempting to fetch resource/);
			assert.match(error.message, /may be unreachable from the extension/);
			assert.match(error.message, /page_fetch/);
			assert.doesNotMatch(error.message, /\.\.|sig=secret/);
			return true;
		});
		assert.ok(requested.length >= 1);
	});
});

test("read_text chunks reassemble a file of any encoding without splitting its characters", async () => {
	const files = chatView(await openWorkspace());
	const tool = filesExtension({ fetch }).tools!.find((tool) => tool.name === "read_text")!;
	const api = { env: files } as unknown as ToolExecutionApi;
	const read = async (args: { path: string; limit?: number; encoding?: string }) => {
		const chunks: string[] = [];
		for (let offset = 0; ; ) {
			const result = await tool.execute({ ...args, offset }, api, context);
			const { text, nextOffset, eof } = result.structuredOutput as { text: string; nextOffset: number; eof: boolean };
			assert.ok(JSON.stringify(result.output).length < 1000, "the preview does not dump the chunk");
			chunks.push(text);
			if (eof) return chunks;
			offset = nextOffset;
		}
	};
	const line = `${"x".repeat(MAX_READ_BYTES - 1)}💧end`;
	getOrThrow(await files.writeFile("large.txt", `\ufeff${line}`, context));
	const chunks = await read({ path: "large.txt" });
	assert.equal(chunks.length, 2);
	assert.equal(chunks.join(""), line);
	getOrThrow(await files.writeFile("mixed.txt", "ab💧汉字\ufeffz", context));
	assert.equal((await read({ path: "mixed.txt", limit: 5 })).join(""), "ab💧汉字\ufeffz");
	getOrThrow(await files.writeFile("latin.txt", new Uint8Array([233]), context));
	assert.deepEqual(await read({ path: "latin.txt", encoding: "windows-1252" }), ["é"]);
	await assert.rejects(read({ path: "latin.txt" }), /not valid utf-8/);
	assert.deepEqual(tool.callers, ["tools"]);
});

test("fetch tries only the https or www form of the same address and never asks for a hidden final URL", async () => {
	assert.deepEqual(redirectGuesses(new URL("http://example.com/docs")), [
		"https://example.com/docs", "https://example.com/docs/", "https://www.example.com/docs", "https://www.example.com/docs/",
		"http://example.com/docs/", "http://www.example.com/docs", "http://www.example.com/docs/",
	]);
	assert.deepEqual(redirectGuesses(new URL("https://127.0.0.1:8443/x")), ["https://127.0.0.1:8443/x/"]);
	const requested: string[] = [];
	const fake = (async (input: RequestInfo | URL) => {
		const href = String(input);
		requested.push(href);
		if (href === "https://www.example.com/docs") return new Response("found", { headers: { "content-type": "text/plain" } });
		throw new TypeError("Failed to fetch.");
	}) as typeof fetch;
	await withFetch(fake, async (call) => {
		const result = await call({ url: "http://example.com/docs" });
		assert.match((result.output![0] as { text: string }).text, /found/);
		assert.deepEqual(requested, ["http://example.com/docs", "https://example.com/docs", "https://example.com/docs/", "https://www.example.com/docs"]);

		requested.length = 0;
		await assert.rejects(call({ url: "https://www.bing.com/search?q=otter" }), (error: Error) => {
			assert.match(error.message, /Failed to fetch/);
			assert.match(error.message, /Only redirects to the https or www form/);
			assert.match(error.message, /tab_open/);
			assert.doesNotMatch(error.message, /otter|request the final URL|sig=/);
			return true;
		});
		assert.ok(requested.every((url) => {
			const target = new URL(url);
			return target.protocol === "https:" && (target.hostname === "www.bing.com" || target.hostname === "bing.com");
		}), "only the https form of the same bare host is requested");
	});
});
