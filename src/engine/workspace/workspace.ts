import { FileError } from "@earendil-works/pi-durable/env";
import type { WorkspaceUsage } from "../../contracts/workspace.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { contentCreatedAt, type ContentSource, type ContentStore, ContentTooLarge, type StoredContent } from "../../lib/content-store.ts";
import { TRASH_KEPT_MS, WORKSPACE_LIMIT_BYTES } from "../../lib/file-limits.ts";
import { Published } from "../published.ts";
import { type EntryTx, type FileEntry, importedFolders, openEntries, rememberImport, transactEntries, TRASH } from "./entries.ts";
import { removeTree, trashed } from "./trees.ts";

const REPLACED_CONTENT_KEPT_MS = 60_000;
const ORPHAN_AGE_MS = 60 * 60 * 1000;
const PUBLISH_DELAY_MS = 50;

export interface WorkspaceOptions {
	readonly content: ContentStore;
	readonly name?: string;
	readonly limit?: number;
	readonly now?: () => number;
	readonly onError?: (error: unknown) => void;
}

export class WorkspaceFull extends FileError {
	constructor(limit: number) {
		super("invalid", `The workspace is full (${formatBytes(limit)}). Delete files you no longer need, or ask the user to.`);
	}
}

export const chatRoot = (chat: number) => `/chats/${chat}`;
export const versionOf = (file: FileEntry) => file.parts.map((part) => `${part.id}:${part.size}`).join();

/** Every file of the user and of all chats: metadata in IndexedDB, contents in the content store. Only the Engine writes the metadata. */
export class Workspace {
	readonly content: ContentStore;
	readonly now: () => number;
	readonly usage: Published<WorkspaceUsage>;
	readonly #db: IDBDatabase;
	readonly #limit: number;
	readonly #onError: (error: unknown) => void;
	readonly #timers = new Set<ReturnType<typeof setTimeout>>();
	readonly #seen = new Map<number, Set<string>>();
	#used = 0;
	#trash = 0;
	#revision = 0;
	#unimported = 0;
	#publishing = false;
	#closed = false;

	private constructor(db: IDBDatabase, { content, limit = WORKSPACE_LIMIT_BYTES, now = Date.now, onError = console.error }: WorkspaceOptions) {
		this.#db = db;
		this.#limit = limit;
		this.#onError = (error) => {
			if (!this.#closed) onError(error);
		};
		this.content = content;
		this.now = now;
		this.usage = new Published(this.#usage());
	}

	static async open(options: WorkspaceOptions): Promise<Workspace> {
		const workspace = new Workspace(await openEntries(options.name ?? "oshawott-workspace"), options);
		await workspace.#load();
		void workspace.#sweep().catch(workspace.#onError);
		return workspace;
	}

	async #load() {
		await transactEntries(this.#db, "readonly", async (tx) => {
			for (const [path, entry] of await tx.below("/")) {
				if (entry.kind !== "file") continue;
				this.#used += entry.size;
				if (path.startsWith(`${TRASH}/`)) this.#trash += entry.size;
			}
		});
		this.usage.set(this.#usage());
	}

	async #sweep() {
		const expired = this.now() - TRASH_KEPT_MS;
		await this.write(async (tx) => {
			for (const { id, at } of await trashed(tx)) if (at < expired) await removeTree(tx, `${TRASH}/${id}`);
		});
		const old = (await this.content.ids()).filter((id) => Date.now() - contentCreatedAt(id) > ORPHAN_AGE_MS);
		await this.content.remove(await this.read((tx) => tx.unreferenced(old)));
	}

	#usage(): WorkspaceUsage {
		return { used: this.#used, trash: this.#trash, limit: this.#limit, revision: this.#revision, unimported: this.#unimported };
	}

	#publish() {
		if (this.#publishing) return;
		this.#publishing = true;
		this.#later(PUBLISH_DELAY_MS, () => {
			this.#publishing = false;
			this.usage.set(this.#usage());
		});
	}

	#later(ms: number, run: () => void) {
		const timer = setTimeout(() => {
			this.#timers.delete(timer);
			run();
		}, ms);
		this.#timers.add(timer);
	}

	read<T>(work: (tx: EntryTx) => Promise<T>): Promise<T> {
		return transactEntries(this.#db, "readonly", work);
	}

	/** Contents in `stored` that `work` leaves out of every entry are removed again. */
	async write<T>(work: (tx: EntryTx) => Promise<T>, stored: readonly StoredContent[] = []): Promise<T> {
		const written = await transactEntries(this.#db, "readwrite", async (tx) => {
			const value = await work(tx);
			const { growth, trashGrowth } = tx;
			if (growth > 0 && this.#used + growth > this.#limit) throw new WorkspaceFull(this.#limit);
			return { value, growth, trashGrowth, unreferenced: await tx.unreferenced(stored.map((content) => content.id)) };
		}).catch((error) => {
			this.#retire(stored.map((content) => content.id), 0);
			throw error;
		});
		this.#used += written.growth;
		this.#trash += written.trashGrowth;
		this.#revision++;
		this.#publish();
		this.#retire(written.unreferenced, REPLACED_CONTENT_KEPT_MS);
		return written.value;
	}

	/** Keeps replaced contents for a while: a reader that opened them reads them lazily. */
	#retire(ids: readonly string[], ms: number) {
		if (!ids.length) return;
		this.#later(ms, () => void this.read((tx) => tx.unreferenced(ids)).then((unused) => this.content.remove(unused)).catch(this.#onError));
	}

	async makeRoom(bytes: number): Promise<void> {
		if (this.#used - this.#trash + bytes > this.#limit) throw new WorkspaceFull(this.#limit);
		const excess = this.#used + bytes - this.#limit;
		if (excess <= 0) return;
		await this.write(async (tx) => {
			for (const { id } of (await trashed(tx)).reverse()) {
				if (-tx.growth >= excess) break;
				await removeTree(tx, `${TRASH}/${id}`);
			}
		});
	}

	/** Stores `source`, then commits what `commit` makes of its parts in one transaction. */
	async writeContent<T>(source: ContentSource, signal: AbortSignal | undefined, commit: (tx: EntryTx, parts: readonly StoredContent[]) => Promise<T>): Promise<T> {
		if (!(source instanceof ReadableStream)) await this.makeRoom(source instanceof Blob ? source.size : source.length);
		let stored: StoredContent;
		try {
			stored = await this.content.write(source, { signal, limit: this.#limit - this.#used + this.#trash });
		} catch (error) {
			if (error instanceof ContentTooLarge) throw new WorkspaceFull(this.#limit);
			if ((error as Error).name === "QuotaExceededError") throw new FileError("unknown", "The browser has no disk space left for more files.");
			throw error;
		}
		await this.makeRoom(stored.size).catch((error) => {
			this.#retire([stored.id], 0);
			throw error;
		});
		return this.write((tx) => commit(tx, stored.size ? [stored] : []), [stored]);
	}

	async clearChat(chat: number): Promise<void> {
		await this.write((tx) => removeTree(tx, chatRoot(chat)));
		this.#seen.delete(chat);
	}

	noteSeen(chat: number, file: FileEntry) {
		const seen = this.#seen.get(chat) ?? new Set();
		this.#seen.set(chat, seen.add(versionOf(file)));
	}

	hasSeen(chat: number, file: FileEntry): boolean {
		return this.#seen.get(chat)?.has(versionOf(file)) === true;
	}

	importedFolders(version: number) {
		return importedFolders(this.#db, version);
	}

	rememberImport(version: number, folders: readonly string[]) {
		return rememberImport(this.#db, version, folders);
	}

	setUnimported(files: number) {
		this.#unimported = files;
		this.#publish();
	}

	close(): void {
		this.#closed = true;
		for (const timer of this.#timers) clearTimeout(timer);
		this.#timers.clear();
		this.usage.close();
		this.#db.close();
		this.content.close();
	}
}
