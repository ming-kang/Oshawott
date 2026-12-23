import { blobPart } from "./bytes.ts";
import { openDatabase, settle, transaction } from "./idb.ts";

/** Firefox takes some 30 ms to create a file in the origin private file system, and well under 1 ms to store a small value. */
const SMALL_BYTES = 64 * 1024;
const CHUNK_BYTES = 8 * 1024 * 1024;
const SMALL_STORE = "small";

export type ContentSource = Uint8Array | Blob | ReadableStream<Uint8Array>;
export type StoredContent = { readonly id: string; readonly size: number };

export class ContentTooLarge extends Error {}

interface WriteOptions {
	readonly signal?: AbortSignal;
	readonly limit?: number;
	readonly onProgress?: (bytes: number) => void;
}

async function* chunksOf(source: ContentSource): AsyncGenerator<Uint8Array | Blob> {
	if (source instanceof Uint8Array) yield source;
	else if (source instanceof Blob) {
		for (let at = 0; at < source.size; at += CHUNK_BYTES) yield source.slice(at, at + CHUNK_BYTES);
	} else {
		const reader = source.getReader();
		try {
			for (let read = await reader.read(); !read.done; read = await reader.read()) yield read.value;
		} finally {
			await reader.cancel().catch(() => undefined);
		}
	}
}

const partOf = (chunk: Uint8Array | Blob) => (chunk instanceof Blob ? chunk : blobPart(chunk));
const newId = (kind: "s" | "f") => `${kind}${Date.now().toString(36)}-${crypto.randomUUID()}`;
export const contentCreatedAt = (id: string) => parseInt(id.slice(1, id.indexOf("-")), 36);

/** Immutable contents by id: small ones in IndexedDB, the rest as files in the origin private file system. */
export class ContentStore {
	readonly #db: IDBDatabase;
	readonly #directory: FileSystemDirectoryHandle;

	private constructor(db: IDBDatabase, directory: FileSystemDirectoryHandle) {
		this.#db = db;
		this.#directory = directory;
	}

	static async open(name = "oshawott-content", root?: FileSystemDirectoryHandle): Promise<ContentStore> {
		const directory = await (root ?? await navigator.storage.getDirectory()).getDirectoryHandle("objects", { create: true });
		return new ContentStore(await openDatabase(name, (db) => { db.createObjectStore(SMALL_STORE); }), directory);
	}

	async write(source: ContentSource, { signal, limit = Infinity, onProgress }: WriteOptions = {}): Promise<StoredContent> {
		const held: BlobPart[] = [];
		let size = 0;
		let file: { id: string; stream: FileSystemWritableFileStream } | undefined;
		const append = async (part: BlobPart) => {
			file ??= await this.#createFile();
			await file.stream.write(part);
		};
		try {
			for await (const chunk of chunksOf(source)) {
				signal?.throwIfAborted();
				size += chunk instanceof Blob ? chunk.size : chunk.length;
				if (size > limit) throw new ContentTooLarge(`The content is larger than ${limit} bytes.`);
				held.push(partOf(chunk));
				if (size <= SMALL_BYTES) continue;
				for (const part of held.splice(0)) await append(part);
				onProgress?.(size);
			}
			signal?.throwIfAborted();
			if (file) {
				await file.stream.close();
				return { id: file.id, size };
			}
			const id = newId("s");
			const bytes = new Uint8Array(await new Blob(held).arrayBuffer());
			await transaction(this.#db, SMALL_STORE, "readwrite", (store) => store.put(bytes, id));
			return { id, size };
		} catch (error) {
			if (file) {
				await file.stream.abort().catch(() => undefined);
				await this.remove([file.id]).catch(() => undefined);
			}
			throw error;
		}
	}

	async #createFile() {
		const id = newId("f");
		const handle = await this.#directory.getFileHandle(id, { create: true });
		return { id, stream: await handle.createWritable() };
	}

	/** Reads lazily; a browser refuses to read on once the content is removed. */
	async blob({ id, size }: StoredContent): Promise<Blob> {
		if (!id.startsWith("s")) return (await (await this.#directory.getFileHandle(id)).getFile()).slice(0, size);
		const bytes = await settle(this.#db.transaction(SMALL_STORE).objectStore(SMALL_STORE).get(id)) as Uint8Array | undefined;
		if (!bytes) throw new DOMException(`No content ${id}`, "NotFoundError");
		return new Blob([blobPart(bytes.subarray(0, size))]);
	}

	async blobOf(parts: readonly StoredContent[]): Promise<Blob> {
		const blobs = await Promise.all(parts.map((part) => this.blob(part)));
		return blobs.length === 1 ? blobs[0]! : new Blob(blobs);
	}

	async remove(ids: readonly string[]): Promise<void> {
		const small = ids.filter((id) => id.startsWith("s"));
		if (small.length) {
			await transaction(this.#db, SMALL_STORE, "readwrite", (store) => small.map((id) => store.delete(id)).at(-1)!);
		}
		for (const id of ids) {
			if (!id.startsWith("s")) await this.#directory.removeEntry(id).catch((error) => {
				if ((error as Error).name !== "NotFoundError") throw error;
			});
		}
	}

	async ids(): Promise<string[]> {
		const ids = await settle(this.#db.transaction(SMALL_STORE).objectStore(SMALL_STORE).getAllKeys()) as string[];
		for await (const id of this.#directory.keys()) ids.push(id);
		return ids;
	}

	close(): void {
		this.#db.close();
	}
}
