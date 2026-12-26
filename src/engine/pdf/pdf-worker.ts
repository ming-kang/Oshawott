import { extractPdf, type PdfRequest } from "./extract.ts";
import type { PdfReply } from "./reader.ts";

const scope = self as unknown as { postMessage(message: PdfReply): void; onmessage: ((event: MessageEvent<PdfRequest>) => void) | null };

scope.onmessage = ({ data }) => void extractPdf(data).then(
	(text) => scope.postMessage({ text }),
	(error: unknown) => scope.postMessage({ error: error instanceof Error ? error.message : String(error) }),
);
