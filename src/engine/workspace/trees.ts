import { isWithin, nameOf, numberedName, parentOf, prefixOf } from "../../lib/workspace-path.ts";
import { problem } from "../../lib/problems.ts";
import { type Entry, type EntryTx, type FileEntry, TRASH } from "./entries.ts";

export async function tree(tx: EntryTx, path: string): Promise<(readonly [string, Entry])[]> {
	const root = await tx.get(path);
	if (root?.kind === "file") return [[path, root]];
	return [...(root ? [[path, root] as const] : []), ...await tx.below(path)];
}

export async function removeTree(tx: EntryTx, path: string) {
	for (const [at] of await tree(tx, path)) await tx.delete(at);
}

export async function moveTree(tx: EntryTx, from: string, to: string) {
	for (const [at, entry] of await tree(tx, from)) {
		await tx.delete(at);
		await tx.put(to + at.slice(from.length), entry);
	}
}

export async function copyTree(tx: EntryTx, from: string, to: string, writer: number | null, now: number) {
	for (const [at, entry] of await tree(tx, from)) {
		await tx.put(to + at.slice(from.length), entry.kind === "file" ? { ...entry, writer, mtimeMs: now } : { kind: "directory", mtimeMs: now });
	}
}

export async function filesOf(tx: EntryTx, path: string): Promise<FileEntry[]> {
	return (await tree(tx, path)).flatMap(([, entry]) => (entry.kind === "file" ? [entry] : []));
}

export async function trashTree(tx: EntryTx, path: string, now: number): Promise<string> {
	const id = crypto.randomUUID();
	await tx.put(`${TRASH}/${id}`, { kind: "directory", mtimeMs: now, trashed: { from: path, at: now } });
	await moveTree(tx, path, `${TRASH}/${id}/${nameOf(path)}`);
	return id;
}

export type Trashed = { readonly id: string; readonly from: string; readonly at: number };

export async function trashed(tx: EntryTx): Promise<Trashed[]> {
	return (await tx.children(TRASH)).flatMap(([path, entry]) =>
		entry.kind === "directory" && entry.trashed ? [{ id: nameOf(path), ...entry.trashed }] : []).sort((a, b) => b.at - a.at);
}

/** `path`, or the same name next to the file that took the name of one of its folders. */
export async function reachable(tx: EntryTx, root: string, path: string): Promise<string> {
	for (let directory = parentOf(path); directory !== root; directory = parentOf(directory)) {
		if ((await tx.get(directory))?.kind === "file") return prefixOf(parentOf(directory)) + nameOf(path);
	}
	return path;
}

/** Creates the missing directories above `path`, up to `root`. */
export async function ensureParents(tx: EntryTx, root: string, path: string, now: number) {
	const missing: string[] = [];
	for (let directory = parentOf(path); directory !== root && isWithin(root, directory); directory = parentOf(directory)) {
		const entry = await tx.get(directory);
		if (entry?.kind === "file") throw problem("problem.nameTaken", nameOf(directory));
		if (entry) break;
		missing.push(directory);
	}
	for (const directory of missing.reverse()) await tx.put(directory, { kind: "directory", mtimeMs: now });
}

export async function freePath(tx: EntryTx, path: string, kind: Entry["kind"], reserved?: ReadonlySet<string>): Promise<string> {
	let free = path;
	for (let number = 2; reserved?.has(free) || await tx.get(free); number++) free = prefixOf(parentOf(path)) + numberedName(nameOf(path), kind, number);
	return free;
}
