export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type ImageMimeType = typeof IMAGE_MIME_TYPES[number];

const starts = (data: Uint8Array, values: readonly number[]) => values.every((value, index) => data[index] === value);
const ascii = (data: Uint8Array, offset: number, text: string) => [...text].every((char, index) => data[offset + index] === char.charCodeAt(0));
const u16le = (data: Uint8Array, at: number) => (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8);
const u16be = (data: Uint8Array, at: number) => ((data[at] ?? 0) << 8) | (data[at + 1] ?? 0);
const u32le = (data: Uint8Array, at: number) => u16le(data, at) + u16le(data, at + 2) * 0x10000;
const u32be = (data: Uint8Array, at: number) => u16be(data, at) * 0x10000 + u16be(data, at + 2);

export function sniffImage(data: Uint8Array): ImageMimeType | undefined {
	if (starts(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) && data.length >= 24 && ascii(data, 12, "IHDR")) return "image/png";
	if (starts(data, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (ascii(data, 0, "GIF87a") || ascii(data, 0, "GIF89a")) return "image/gif";
	if (ascii(data, 0, "RIFF") && ascii(data, 8, "WEBP")) return "image/webp";
	return undefined;
}

function jpegScan(data: Uint8Array, start: number): boolean {
	let entropy = false;
	for (let offset = start; offset < data.length;) {
		if (data[offset] !== 0xff) {
			entropy = true;
			offset++;
			continue;
		}
		while (data[offset] === 0xff) offset++;
		const marker = data[offset++];
		if (marker === 0x00) {
			entropy = true;
			continue;
		}
		if (marker !== undefined && marker >= 0xd0 && marker <= 0xd7) continue;
		return marker === 0xd9 && entropy;
	}
	return false;
}

function completeJpeg(data: Uint8Array): boolean {
	if (data.length < 6 || data.at(-2) !== 0xff || data.at(-1) !== 0xd9) return false;
	let offset = 2;
	while (offset + 4 <= data.length - 2) {
		if (data[offset] !== 0xff) return false;
		while (data[offset] === 0xff) offset++;
		const marker = data[offset++];
		if (marker === 0x01 || (marker !== undefined && marker >= 0xd0 && marker <= 0xd7)) continue;
		const length = u16be(data, offset);
		if (length < 2 || offset + length > data.length - 2) return false;
		if (marker === 0xda) return jpegScan(data, offset + length);
		offset += length;
	}
	return false;
}

function gifBlocks(data: Uint8Array, start: number): { offset: number; bytes: boolean } | undefined {
	let offset = start;
	let bytes = false;
	while (offset < data.length) {
		const length = data[offset++]!;
		if (length === 0) return { offset, bytes };
		bytes = true;
		offset += length;
		if (offset > data.length) return undefined;
	}
	return undefined;
}

const LZW_CODE_SIZE_BYTES = 1;

function completeGif(data: Uint8Array): boolean {
	if (data.length < 15) return false;
	const packed = data[10]!;
	let offset = 13 + (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0);
	let images = 0;
	while (offset < data.length) {
		const marker = data[offset];
		if (marker === 0x3b) return images > 0;
		if (marker === 0x21) {
			const blocks = gifBlocks(data, offset + 2);
			if (!blocks) return false;
			offset = blocks.offset;
			continue;
		}
		if (marker !== 0x2c || offset + 10 > data.length) return false;
		const local = data[offset + 9]!;
		offset += 10 + (local & 0x80 ? 3 * (1 << ((local & 7) + 1)) : 0);
		if (offset >= data.length) return false;
		const blocks = gifBlocks(data, offset + LZW_CODE_SIZE_BYTES);
		if (!blocks?.bytes) return false;
		offset = blocks.offset;
		images++;
	}
	return false;
}

function completeWebp(data: Uint8Array): boolean {
	if (data.length < 20) return false;
	const end = Math.min(data.length, u32le(data, 4) + 8);
	let offset = 12;
	while (offset + 8 <= end) {
		const size = u32le(data, offset + 4);
		const next = offset + 8 + size + (size & 1);
		if (next > end || next <= offset) return false;
		if ((ascii(data, offset, "VP8 ") || ascii(data, offset, "VP8L")) && size > 0) return true;
		if (ascii(data, offset, "ANMF") && size >= 24 && (ascii(data, offset + 24, "VP8 ") || ascii(data, offset + 24, "VP8L"))) {
			const frameBytes = u32le(data, offset + 28);
			if (frameBytes > 0 && offset + 32 + frameBytes <= offset + 8 + size) return true;
		}
		offset = next;
	}
	return false;
}

export function completeImage(data: Uint8Array, mimeType: ImageMimeType): boolean {
	if (mimeType === "image/jpeg") return completeJpeg(data);
	if (mimeType === "image/gif") return completeGif(data);
	if (mimeType === "image/webp") return completeWebp(data);
	let offset = 8;
	let pixels = false;
	while (offset + 12 <= data.length) {
		const length = u32be(data, offset);
		const next = offset + length + 12;
		if (next <= offset || next > data.length) return false;
		if (ascii(data, offset + 4, "IDAT") && length > 0) pixels = true;
		if (ascii(data, offset + 4, "IEND")) return pixels && length === 0;
		offset = next;
	}
	return false;
}

export function imageDimensions(data: Uint8Array, mimeType: ImageMimeType): { width: number; height: number } | undefined {
	if (mimeType === "image/png") return { width: u32be(data, 16), height: u32be(data, 20) };
	if (mimeType === "image/gif") return data.length < 10 ? undefined : { width: u16le(data, 6), height: u16le(data, 8) };
	if (mimeType === "image/webp") {
		if (data.length < 30) return undefined;
		if (ascii(data, 12, "VP8 ")) return { width: u16le(data, 26) & 0x3fff, height: u16le(data, 28) & 0x3fff };
		if (ascii(data, 12, "VP8L")) {
			const bits = u32le(data, 21);
			return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
		}
		if (ascii(data, 12, "VP8X")) {
			const dimension = (at: number) => u16le(data, at) + ((data[at + 2] ?? 0) << 16) + 1;
			return { width: dimension(24), height: dimension(27) };
		}
		return undefined;
	}
	for (let offset = 2; offset + 9 <= data.length;) {
		if (data[offset] !== 0xff) return undefined;
		const marker = data[offset + 1]!;
		if (marker === 0xff) { offset++; continue; }
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return { width: u16be(data, offset + 7), height: u16be(data, offset + 5) };
		}
		offset += 2 + u16be(data, offset + 2);
	}
	return undefined;
}
