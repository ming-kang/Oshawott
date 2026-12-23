export const WORKSPACE = "/workspace";

export type Entry = { readonly kind: "file" | "directory"; readonly size: number; readonly mtimeMs: number };

export interface FileTx {
	get(path: string): Promise<Entry | undefined>;
	data(path: string): Promise<Uint8Array | undefined>;
	below(dir: string): Promise<(readonly [string, Entry])[]>;
	put(path: string, entry: Entry, data?: Uint8Array): void;
	delete(path: string): void;
}

export async function workspaceBytes(tx: FileTx): Promise<number> {
	return (await tx.below(WORKSPACE)).reduce((sum, [, entry]) => sum + (entry.kind === "file" ? entry.size : 0), 0);
}

export interface FileBackend {
	/** `fn` awaits nothing but the transaction's own reads (an IndexedDB transaction ends at the first await of anything else). */
	transact<T>(chat: number, mode: "readonly" | "readwrite", fn: (tx: FileTx) => Promise<T>): Promise<T>;
	clear(chat: number): Promise<void>;
	close?(): void;
}

export function resolvePath(cwd: string, path: string): string {
	const parts: string[] = [];
	for (const part of (path.startsWith("/") ? path : `${cwd}/${path}`).split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	return `/${parts.join("/")}`;
}

export const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

const COPY_BATCH_BYTES = 8 * 1024 * 1024;

type StoredFile = readonly [path: string, entry: Entry];

function batches(files: readonly StoredFile[]): StoredFile[][] {
	const result: StoredFile[][] = [];
	let bytes = COPY_BATCH_BYTES;
	for (const item of files) {
		if (bytes >= COPY_BATCH_BYTES) {
			result.push([]);
			bytes = 0;
		}
		result.at(-1)!.push(item);
		bytes += item[1].size;
	}
	return result;
}

export async function copyWorkspace(files: FileBackend, from: number, to: number, now: () => number): Promise<void> {
	const copied = await files.transact(from, "readonly", async (tx) => ({ root: await tx.get(WORKSPACE), files: await tx.below(WORKSPACE) }));
	await files.transact(to, "readwrite", async (tx) => {
		tx.put(WORKSPACE, copied.root ?? { kind: "directory", size: 0, mtimeMs: now() });
		for (const [path, file] of copied.files) if (file.kind !== "file") tx.put(path, file);
	});
	for (const batch of batches(copied.files.filter(([, file]) => file.kind === "file"))) {
		const reads = await files.transact(from, "readonly", async (tx) =>
			Promise.all(batch.map(async ([path, file]) => [path, file, (await tx.data(path)) ?? new Uint8Array()] as const)));
		await files.transact(to, "readwrite", async (tx) => {
			for (const [path, file, data] of reads) tx.put(path, file, data);
		});
	}
}
