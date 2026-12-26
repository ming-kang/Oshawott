import { getDocument, InvalidPDFException, PasswordException, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";

export interface PdfRequest {
	readonly data: Uint8Array;
	readonly from: number;
	readonly maxChars: number;
	/** The directory of the character maps that PDFs in Chinese, Japanese and Korean may refer to. */
	readonly cMapUrl?: string;
}

export type PdfText = {
	readonly pages: number;
	readonly read: { page: number; text: string; truncated?: true }[];
	readonly nextPage?: number;
};

/** pdf.js looks here before it starts a worker of its own; this already runs in one. */
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = { WorkerMessageHandler };

/** pdf.js's own needs a document, or `Response.bytes()`, which the oldest supported Chromium lacks. */
class CharacterMaps {
	readonly #url: string | undefined;

	constructor({ cMapUrl }: { cMapUrl?: string }) {
		this.#url = cMapUrl;
	}

	async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const response = kind === "cMapUrl" && this.#url ? await fetch(this.#url + filename) : undefined;
		if (!response?.ok) throw new Error(`${filename} is not part of this build.`);
		return new Uint8Array(await response.arrayBuffer());
	}
}

function explained(error: unknown): Error {
	if (error instanceof PasswordException) return new Error("This PDF is protected by a password, so it cannot be read.");
	if (error instanceof InvalidPDFException) return new Error("This is not a PDF, or it is damaged.");
	return error instanceof Error ? error : new Error(String(error));
}

export async function extractPdf({ data, from, maxChars, cMapUrl }: PdfRequest): Promise<PdfText> {
	const task = getDocument({ data, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, verbosity: VerbosityLevel.ERRORS, ...(cMapUrl ? { cMapUrl, cMapPacked: true, BinaryDataFactory: CharacterMaps } : {}) });
	try {
		const document = await task.promise;
		const pages = document.numPages;
		if (from > pages) throw new Error(`There is no page ${from}: this PDF has ${pages}.`);
		const read: { page: number; text: string; truncated?: true }[] = [];
		let left = maxChars;
		for (let number = from; number <= pages; number++) {
			const page = await document.getPage(number);
			const { items } = await page.getTextContent();
			const text = items.map((item) => ("str" in item ? `${item.str}${item.hasEOL ? "\n" : ""}` : "")).join("").trim();
			page.cleanup();
			if (text.length > left && read.length) return { pages, read, nextPage: number };
			read.push({ page: number, text: text.slice(0, left), ...(text.length > left ? { truncated: true } : {}) });
			left -= Math.min(text.length, left);
		}
		return { pages, read };
	} catch (error) {
		throw explained(error);
	} finally {
		await task.destroy();
	}
}
