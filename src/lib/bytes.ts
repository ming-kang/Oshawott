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
