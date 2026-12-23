export function formatBytes(bytes: number): string {
	const units = ["B", "KiB", "MiB", "GiB"];
	let unit = 0;
	let value = bytes;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${Number(value.toFixed(1))} ${units[unit]}`;
}

/**
 * A Blob copies its parts synchronously at construction, so wrapping the view in another
 * `new Uint8Array` first is a full extra copy of the bytes.
 */
export const blobPart = (bytes: Uint8Array): BlobPart => bytes as unknown as BlobPart;

export async function readBody(
	response: Response, limit: number, tooLarge = () => new Error(`The response is larger than ${limit / 1024 / 1024} MiB.`),
): Promise<Uint8Array> {
	if (!response.body) return new Uint8Array();
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > limit) {
			await reader.cancel().catch(() => undefined);
			throw tooLarge();
		}
		chunks.push(value);
	}
	const body = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		body.set(chunk, at);
		at += chunk.length;
	}
	return body;
}
