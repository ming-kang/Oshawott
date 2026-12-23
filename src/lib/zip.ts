const CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_BYTES = 0xffff_ffff;
const MAX_ZIP_FILES = 0xffff;
const UTF8_NAMES = 0x0800;

export class ZipTooLarge extends Error {}

export type ZipFile = { readonly name: string; readonly mtimeMs: number; readonly blob: Blob };

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
	let value = byte;
	for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb8_8320 : value >>> 1;
	return value;
});

async function crc32(blob: Blob): Promise<number> {
	let crc = 0xffff_ffff;
	for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
		for (const byte of new Uint8Array(await blob.slice(at, at + CHUNK_BYTES).arrayBuffer())) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
	}
	return ~crc >>> 0;
}

function dosTime(ms: number): number {
	const date = new Date(Math.max(ms, new Date(1980, 0, 1).getTime()));
	return ((date.getFullYear() - 1980) << 25 | (date.getMonth() + 1) << 21 | date.getDate() << 16
		| date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1) >>> 0;
}

function record(signature: number, fields: readonly (readonly [bytes: 2 | 4, value: number])[]): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(4 + fields.reduce((sum, [size]) => sum + size, 0));
	const view = new DataView(bytes.buffer);
	view.setUint32(0, signature, true);
	let at = 4;
	for (const [size, value] of fields) {
		if (size === 2) view.setUint16(at, value, true);
		else view.setUint32(at, value, true);
		at += size;
	}
	return bytes;
}

/** Stores the files uncompressed, so that the archive only refers to their contents instead of holding them in memory. */
export async function zipOf(files: readonly ZipFile[]): Promise<Blob> {
	const local: BlobPart[] = [];
	const directory: BlobPart[] = [];
	let offset = 0;
	let directoryBytes = 0;
	if (files.length > MAX_ZIP_FILES || files.reduce((sum, file) => sum + file.blob.size + 2 * file.name.length + 200, 0) > MAX_ZIP_BYTES) throw new ZipTooLarge();
	for (const { name, mtimeMs, blob } of files) {
		const nameBytes = new TextEncoder().encode(name);
		const shared = [
			[2, 20], [2, UTF8_NAMES], [2, 0], [4, dosTime(mtimeMs)], [4, await crc32(blob)], [4, blob.size], [4, blob.size], [2, nameBytes.length], [2, 0],
		] as const;
		const header = record(0x0403_4b50, shared);
		local.push(header, nameBytes, blob);
		directory.push(record(0x0201_4b50, [[2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), nameBytes);
		offset += header.length + nameBytes.length + blob.size;
		directoryBytes += 46 + nameBytes.length;
	}
	const end = record(0x0605_4b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, directoryBytes], [4, offset], [2, 0]]);
	return new Blob([...local, ...directory, end], { type: "application/zip" });
}
