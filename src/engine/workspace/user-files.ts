import type { OpenedFile, TrashedEntry, WorkspaceEntry } from "../../contracts/workspace.ts";
import type { StoredContent } from "../../lib/content-store.ts";
import { problem } from "../../lib/problems.ts";
import { isFileName, isWithin, nameOf, parentOf, prefixOf, resolvePath, WORKSPACE } from "../../lib/workspace-path.ts";
import { type Entry, type EntryTx, type FileEntry, TRASH } from "./entries.ts";
import { copyTree, ensureParents, filesOf, freePath, moveTree, removeTree, trashed, trashTree, tree } from "./trees.ts";
import type { Workspace } from "./workspace.ts";

const entryOf = (path: string, entry: Entry): WorkspaceEntry =>
	({ path, kind: entry.kind, size: entry.kind === "file" ? entry.size : 0, mtimeMs: entry.mtimeMs });

const openedOf = (path: string, { size, mtimeMs, parts }: FileEntry): OpenedFile => ({ path, size, mtimeMs, parts: [...parts] });

function workspacePath(path: string): string {
	if (resolvePath(WORKSPACE, path) !== path || !isWithin(WORKSPACE, path)) throw problem("problem.path", path);
	return path;
}

function itemPath(path: string): string {
	if (workspacePath(path) === WORKSPACE || !path.slice(WORKSPACE.length + 1).split("/").every(isFileName)) throw problem("problem.fileName", nameOf(path));
	return path;
}

/** Items inside another selected folder move along with it. */
const topmost = (paths: readonly string[]) => paths.map(itemPath).filter((path) => !paths.some((other) => other !== path && isWithin(other, path)));

function score(path: string, query: string): number {
	const name = nameOf(path).toLowerCase();
	if (name === query) return 0;
	if (name.startsWith(query)) return 1;
	if (name.includes(query)) return 2;
	if (path.toLowerCase().includes(query)) return 3;
	let at = 0;
	for (const character of path.toLowerCase()) if (character === query[at]) at++;
	return at === query.length ? 4 : Infinity;
}

/** What the user does with the workspace: nothing is overwritten, and what is deleted can be restored for a while. */
export class UserFiles {
	readonly #workspace: Workspace;

	constructor(workspace: Workspace) {
		this.#workspace = workspace;
	}

	#directory(tx: EntryTx, path: string): Promise<boolean> {
		return path === WORKSPACE ? Promise.resolve(true) : tx.get(path).then((entry) => entry?.kind === "directory");
	}

	async #requireDirectory(tx: EntryTx, path: string) {
		if (!await this.#directory(tx, path)) throw problem("problem.missingFile", path);
	}

	async #require(tx: EntryTx, path: string): Promise<Entry> {
		const entry = await tx.get(path);
		if (!entry) throw problem("problem.missingFile", path);
		return entry;
	}

	list(path: string): Promise<WorkspaceEntry[] | null> {
		workspacePath(path);
		return this.#workspace.read(async (tx) =>
			await this.#directory(tx, path) ? (await tx.children(path)).map(([path, entry]) => entryOf(path, entry)) : null);
	}

	async search(query: string, limit: number): Promise<WorkspaceEntry[]> {
		const wanted = query.trim().toLowerCase();
		const entries = await this.#workspace.read((tx) => tx.below(WORKSPACE));
		return entries.filter(([, entry]) => wanted || entry.kind === "file")
			.map(([path, entry]) => ({ entry: entryOf(path, entry), score: score(path.slice(WORKSPACE.length + 1), wanted) }))
			.filter((item) => item.score < Infinity)
			.sort((a, b) => (wanted ? a.score - b.score : 0) || b.entry.mtimeMs - a.entry.mtimeMs || a.entry.path.length - b.entry.path.length)
			.slice(0, limit)
			.map((item) => item.entry);
	}

	open(path: string): Promise<OpenedFile | null> {
		workspacePath(path);
		return this.#workspace.read(async (tx) => {
			const entry = await tx.get(path);
			return entry?.kind === "file" ? openedOf(path, entry) : null;
		});
	}

	files(paths: readonly string[]): Promise<OpenedFile[]> {
		return this.#workspace.read(async (tx) => {
			const trees = await Promise.all(topmost(paths).map((path) => tree(tx, path)));
			return trees.flat().flatMap(([path, entry]) => (entry.kind === "file" ? [openedOf(path, entry)] : []));
		});
	}

	taken(paths: readonly string[]): Promise<string[]> {
		return this.#workspace.read(async (tx) => {
			const found = await Promise.all(paths.map(async (path) => await tx.get(itemPath(path)) ? [path] : []));
			return found.flat();
		});
	}

	async add(path: string, parts: readonly StoredContent[], replace: boolean): Promise<string> {
		itemPath(path);
		const { now } = this.#workspace;
		const checked = await Promise.all(parts.map(async (part) => ({ id: part.id, size: (await this.#workspace.content.blob(part)).size })));
		const size = checked.reduce((sum, part) => sum + part.size, 0);
		await this.#workspace.makeRoom(size);
		return this.#workspace.write(async (tx) => {
			await ensureParents(tx, WORKSPACE, path, now());
			const old = await tx.get(path);
			if (old?.kind === "file" && replace) await trashTree(tx, path, now());
			const target = await freePath(tx, path, "file");
			await tx.put(target, { kind: "file", size, mtimeMs: now(), writer: null, parts: checked.filter((part) => part.size > 0) });
			return target;
		}, checked);
	}

	createFolder(path: string): Promise<string> {
		itemPath(path);
		return this.#workspace.write(async (tx) => {
			await this.#requireDirectory(tx, parentOf(path));
			const target = await freePath(tx, path, "directory");
			await tx.put(target, { kind: "directory", mtimeMs: this.#workspace.now() });
			return target;
		});
	}

	rename(path: string, name: string): Promise<string> {
		itemPath(path);
		const target = itemPath(`${prefixOf(parentOf(path))}${name}`);
		if (target === path) return Promise.resolve(path);
		return this.#workspace.write(async (tx) => {
			await this.#require(tx, path);
			if (await tx.get(target)) throw problem("problem.nameTaken", name);
			await moveTree(tx, path, target);
			return target;
		});
	}

	move(paths: readonly string[], to: string): Promise<string[]> {
		workspacePath(to);
		return this.#workspace.write(async (tx) => {
			await this.#requireDirectory(tx, to);
			const moved: string[] = [];
			for (const path of topmost(paths)) {
				const { kind } = await this.#require(tx, path);
				if (isWithin(path, to)) throw problem("problem.intoItself", nameOf(path));
				const target = parentOf(path) === to ? path : await freePath(tx, prefixOf(to) + nameOf(path), kind);
				if (target !== path) await moveTree(tx, path, target);
				moved.push(target);
			}
			return moved;
		});
	}

	async copy(paths: readonly string[], to: string): Promise<string[]> {
		workspacePath(to);
		const sources = topmost(paths);
		const files = await this.#workspace.read(async (tx) => Promise.all(sources.map((path) => filesOf(tx, path))));
		await this.#workspace.makeRoom(files.flat().reduce((sum, file) => sum + file.size, 0));
		return this.#workspace.write(async (tx) => {
			await this.#requireDirectory(tx, to);
			const copied: string[] = [];
			for (const path of sources) {
				const { kind } = await this.#require(tx, path);
				if (isWithin(path, to)) throw problem("problem.intoItself", nameOf(path));
				const target = await freePath(tx, prefixOf(to) + nameOf(path), kind);
				await copyTree(tx, path, target, null, this.#workspace.now());
				copied.push(target);
			}
			return copied;
		});
	}

	/** Copies a chat's own file, named by its stored path, to the top of the workspace. */
	async keep(stored: string, name: string): Promise<string> {
		const target = itemPath(`${WORKSPACE}/${name}`);
		await this.#workspace.makeRoom((await this.#workspace.read((tx) => filesOf(tx, stored))).reduce((sum, file) => sum + file.size, 0));
		return this.#workspace.write(async (tx) => {
			if (!await tx.get(stored)) throw problem("problem.missingFile", name);
			const free = await freePath(tx, target, "file");
			await copyTree(tx, stored, free, null, this.#workspace.now());
			return free;
		});
	}

	remove(paths: readonly string[]): Promise<string[]> {
		return this.#workspace.write(async (tx) => {
			const ids: string[] = [];
			for (const path of topmost(paths)) if (await tx.get(path)) ids.push(await trashTree(tx, path, this.#workspace.now()));
			return ids;
		});
	}

	trash(): Promise<TrashedEntry[]> {
		return this.#workspace.read(async (tx) => {
			const items: TrashedEntry[] = [];
			for (const { id, from, at } of await trashed(tx)) {
				const [item] = await tx.children(`${TRASH}/${id}`);
				if (!item) continue;
				const size = (await filesOf(tx, item[0])).reduce((sum, file) => sum + file.size, 0);
				items.push({ id, from, kind: item[1].kind, size, at });
			}
			return items;
		});
	}

	restore(ids: readonly string[]): Promise<string[]> {
		return this.#workspace.write(async (tx) => {
			const restored: string[] = [];
			for (const { id, from } of await trashed(tx)) {
				if (!ids.includes(id)) continue;
				const [item] = await tx.children(`${TRASH}/${id}`);
				if (item) {
					await ensureParents(tx, WORKSPACE, from, this.#workspace.now());
					const target = await freePath(tx, from, item[1].kind);
					await moveTree(tx, item[0], target);
					restored.push(target);
				}
				await tx.delete(`${TRASH}/${id}`);
			}
			return restored;
		});
	}

	purge(ids?: readonly string[]): Promise<void> {
		return this.#workspace.write(async (tx) => {
			for (const { id } of await trashed(tx)) if (!ids || ids.includes(id)) await removeTree(tx, `${TRASH}/${id}`);
		});
	}
}
