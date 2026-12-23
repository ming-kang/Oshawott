import { openDatabase, settle } from "../../lib/idb.ts";
import { ATTACHMENTS_DIR } from "../../lib/attachments.ts";
import { isFileName, isWithin, WORKSPACE } from "../../lib/workspace-path.ts";
import { chatTitle } from "../chats.ts";
import type { ChatRecord } from "../docs.ts";
import { ensureParents, freePath } from "./trees.ts";
import { chatRoot, type Workspace } from "./workspace.ts";

const IMPORTED = `${WORKSPACE}/Imported`;
const STORES = ["meta", "data"];
const AFTER_EVERY_PATH: IDBValidKey = [];

type OldEntry = { kind: "file" | "directory"; size: number; mtimeMs: number };
type OldFile = { readonly key: [number, string]; readonly path: string; readonly entry: OldEntry };

function folderName(title: string): string {
	const name = title.replace(/[\\/:\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 60).trim();
	return isFileName(name) ? name : "Chat";
}

async function filesOfVersion(db: IDBDatabase, version: number): Promise<OldFile[]> {
	const meta = db.transaction("meta").objectStore("meta");
	const range = IDBKeyRange.bound([version], [version, AFTER_EVERY_PATH]);
	const [keys, entries] = await Promise.all([settle(meta.getAllKeys(range)), settle(meta.getAll(range) as IDBRequest<OldEntry[]>)]);
	return keys.map((key, at) => ({ key: key as [number, string], path: (key as [number, string])[1], entry: entries[at]! }))
		.filter(({ path, entry }) => entry.kind === "file" && path.startsWith(`${WORKSPACE}/`));
}

function forget(db: IDBDatabase, key: IDBValidKey): Promise<void> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORES, "readwrite");
		for (const store of STORES) tx.objectStore(store).delete(key);
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error);
	});
}

/** Each version's folders, its own first: a version other than the current one gets a folder for the files that differ. */
async function planFolders(workspace: Workspace, chat: ChatRecord, versions: readonly number[]): Promise<Map<number, readonly string[]>> {
	const folders = new Map<number, readonly string[]>();
	for (const version of versions) {
		const known = await workspace.importedFolders(version);
		if (known) folders.set(version, known);
	}
	const reserved = new Set(await workspace.allImportedFolders());
	const free = (path: string) => workspace.read((tx) => freePath(tx, path, "directory", reserved));
	const main = [...folders.values()][0]?.at(-1) ?? await free(`${IMPORTED}/${folderName(chatTitle(chat))}`);
	for (const [at, version] of versions.entries()) {
		if (folders.has(version)) continue;
		const own = at === 0 && folders.size === 0 ? [main] : [await free(`${main} (version ${chat.versions.findIndex((item) => item.id === version) + 1})`), main];
		folders.set(version, own);
		await workspace.rememberImport(version, own);
	}
	return folders;
}

/**
 * Until 0.4 every version of a chat had its own files in this database. Each file moves on its own, so an import that
 * was interrupted or ran out of space goes on at the next start.
 */
export async function importLegacyFiles(workspace: Workspace, chats: readonly ChatRecord[], name: string, onError: (error: unknown) => void): Promise<void> {
	if (!(await indexedDB.databases()).some((database) => database.name === name)) return;
	const db = await openDatabase(name, () => {});
	let left = 0;
	try {
		for (const chat of chats) {
			const versions = [chat.current, ...chat.versions.map((version) => version.id).filter((id) => id !== chat.current)];
			const files = new Map<number, OldFile[]>();
			for (const version of versions) {
				const found = await filesOfVersion(db, version);
				if (found.length) files.set(version, found);
			}
			if (!files.size) continue;
			const folders = await planFolders(workspace, chat, versions);
			for (const [version, found] of files) {
				const [own, main] = folders.get(version)!;
				for (const { key, path, entry } of found) {
					const relative = path.slice(WORKSPACE.length);
					const attachment = isWithin(ATTACHMENTS_DIR, relative);
					const shared = (attachment ? chatRoot(chat.id) : main ?? own) + relative;
					try {
						const present = await workspace.read((tx) => tx.get(shared));
						if (present?.kind !== "file" || present.size !== entry.size || present.mtimeMs !== entry.mtimeMs) {
							const [root, place] = attachment && !present ? [chatRoot(chat.id) + ATTACHMENTS_DIR, shared] : [WORKSPACE, own + relative];
							const bytes = await settle(db.transaction("data").objectStore("data").get(key)) as Uint8Array | ArrayBuffer | undefined;
							await workspace.writeContent(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? new ArrayBuffer(0)), undefined, async (tx, parts) => {
								await ensureParents(tx, root, place, entry.mtimeMs);
								await tx.put(await freePath(tx, place, "file"), { kind: "file", size: entry.size, mtimeMs: entry.mtimeMs, writer: null, parts });
							});
						}
						await forget(db, key);
					} catch (error) {
						if (left++ === 0) onError(error);
					}
				}
			}
		}
	} finally {
		db.close();
	}
	workspace.setUnimported(left);
	if (!left) await settle(indexedDB.deleteDatabase(name));
}
