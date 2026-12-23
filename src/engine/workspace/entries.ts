import type { StoredContent } from "../../lib/content-store.ts";
import { openDatabase, settle } from "../../lib/idb.ts";
import { isWithin, parentOf, prefixOf } from "../../lib/workspace-path.ts";

export type DirectoryEntry = {
	readonly kind: "directory";
	readonly mtimeMs: number;
	readonly trashed?: { readonly from: string; readonly at: number };
};
/** `writer` is the chat that last wrote the file, null for the user. */
export type FileEntry = {
	readonly kind: "file";
	readonly size: number;
	readonly mtimeMs: number;
	readonly writer: number | null;
	readonly parts: readonly StoredContent[];
};
export type Entry = DirectoryEntry | FileEntry;
type Row = Entry & { readonly parent: string; readonly contents?: readonly string[] };

export const TRASH = "/trash";
const ENTRIES = "entries";
const IMPORTS = "imports";
const CHARACTER_AFTER_SLASH = "0";

export const openEntries = (name: string) => openDatabase(name, (db) => {
	const entries = db.createObjectStore(ENTRIES);
	entries.createIndex("parent", "parent");
	entries.createIndex("contents", "contents", { multiEntry: true });
	db.createObjectStore(IMPORTS);
});

const sizeOf = (entry: Entry | undefined) => (entry?.kind === "file" ? entry.size : 0);

export class EntryTx {
	readonly #store: IDBObjectStore;
	readonly #released = new Set<string>();
	growth = 0;
	trashGrowth = 0;

	constructor(store: IDBObjectStore) {
		this.#store = store;
	}

	get(path: string): Promise<Entry | undefined> {
		return settle(this.#store.get(path) as IDBRequest<Entry | undefined>);
	}

	async children(directory: string): Promise<(readonly [string, Entry])[]> {
		const index = this.#store.index("parent");
		const [paths, entries] = await Promise.all([settle(index.getAllKeys(directory)), settle(index.getAll(directory) as IDBRequest<Entry[]>)]);
		return paths.map((path, at) => [path as string, entries[at]!] as const);
	}

	async below(directory: string): Promise<(readonly [string, Entry])[]> {
		const range = IDBKeyRange.bound(prefixOf(directory), `${prefixOf(directory).slice(0, -1)}${CHARACTER_AFTER_SLASH}`, false, true);
		const [paths, entries] = await Promise.all([settle(this.#store.getAllKeys(range)), settle(this.#store.getAll(range) as IDBRequest<Entry[]>)]);
		return paths.map((path, at) => [path as string, entries[at]!] as const);
	}

	async put(path: string, entry: Entry): Promise<void> {
		await this.#replace(path, entry);
		const row: Row = { ...entry, parent: parentOf(path), ...(entry.kind === "file" ? { contents: entry.parts.map((part) => part.id) } : {}) };
		await settle(this.#store.put(row, path));
	}

	async delete(path: string): Promise<void> {
		await this.#replace(path, undefined);
		await settle(this.#store.delete(path));
	}

	async #replace(path: string, next: Entry | undefined) {
		const previous = await this.get(path);
		if (previous?.kind === "file") for (const part of previous.parts) this.#released.add(part.id);
		const growth = sizeOf(next) - sizeOf(previous);
		this.growth += growth;
		if (isWithin(TRASH, path)) this.trashGrowth += growth;
	}

	async unreferenced(candidates: Iterable<string> = []): Promise<string[]> {
		const ids = [...new Set([...this.#released, ...candidates])];
		const counts = await Promise.all(ids.map((id) => settle(this.#store.index("contents").count(id))));
		return ids.filter((_, at) => counts[at] === 0);
	}
}

/** `work` awaits nothing but the transaction's own requests: IndexedDB ends a transaction at the first await of anything else. */
export function transactEntries<T>(db: IDBDatabase, mode: "readonly" | "readwrite", work: (tx: EntryTx) => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const tx = db.transaction(ENTRIES, mode);
		let result: { value: T } | undefined;
		let failure: { error: unknown } | undefined;
		tx.oncomplete = () => failure ? reject(failure.error) : result ? resolve(result.value) : reject(new Error("The file transaction ended early"));
		tx.onabort = () => reject(failure ? failure.error : tx.error ?? new Error("The file transaction was aborted"));
		work(new EntryTx(tx.objectStore(ENTRIES))).then((value) => { result = { value }; }, (error) => {
			failure = { error };
			try {
				tx.abort();
			} catch {
				reject(error);
			}
		});
	});
}

export const importedFolders = (db: IDBDatabase, version: number): Promise<readonly string[] | undefined> =>
	settle(db.transaction(IMPORTS).objectStore(IMPORTS).get(version) as IDBRequest<readonly string[] | undefined>);

export const allImportedFolders = async (db: IDBDatabase): Promise<string[]> =>
	(await settle(db.transaction(IMPORTS).objectStore(IMPORTS).getAll() as IDBRequest<string[][]>)).flat();

export function rememberImport(db: IDBDatabase, version: number, folders: readonly string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(IMPORTS, "readwrite");
		tx.objectStore(IMPORTS).put(folders, version);
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error);
	});
}
