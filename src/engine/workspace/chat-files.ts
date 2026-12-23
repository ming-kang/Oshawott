import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import {
	type BinaryReader, type DirReader, err, ExecutionError, type ExecutionEnv, FileError, type FileErrorCode, type FileInfo, type FileListEntry,
	type FileListing, type FileWatcher, LineScanner, type ListFilesOptions, ok, type Result, type ShellExecOptions, type ShellExecResult,
	StreamDecoder, type TextLine, type TextLineReader,
} from "@earendil-works/pi-durable/env";
import type { OpenedFile } from "../../contracts/workspace.ts";
import { ATTACHMENTS_DIR } from "../../lib/attachments.ts";
import { formatBytes } from "../../lib/bytes.ts";
import type { Context } from "../../lib/chord.ts";
import type { ContentSource, StoredContent } from "../../lib/content-store.ts";
import { MAX_WHOLE_FILE_BYTES } from "../../lib/file-limits.ts";
import { isWithin, nameOf, parentOf, prefixOf, resolvePath, WORKSPACE } from "../../lib/workspace-path.ts";
import type { DirectoryEntry, Entry, EntryTx, FileEntry } from "./entries.ts";
import { copyTree, ensureParents, filesOf, moveTree, removeTree, trashTree } from "./trees.ts";
import { chatRoot, versionOf, type Workspace } from "./workspace.ts";

const TMP = "/tmp";
const ROOTS = [ATTACHMENTS_DIR, TMP, WORKSPACE] as const;
const ALWAYS_THERE: DirectoryEntry = { kind: "directory", mtimeMs: 0 };
const READ_CHUNK_BYTES = 4 * 1024 * 1024;

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function bySegments(a: readonly string[], b: readonly string[]): number {
	for (let i = 0; i < Math.min(a.length, b.length); i++) {
		const order = byName(a[i]!, b[i]!);
		if (order) return order;
	}
	return a.length - b.length;
}

const encoder = new TextEncoder();
const utf8KeepingBom = new TextDecoder("utf-8", { ignoreBOM: true });
const bytesOf = (content: string | Uint8Array) => (typeof content === "string" ? encoder.encode(content) : content);

function refuse(code: FileErrorCode, message: string, path?: string): never {
	throw new FileError(code, message, path);
}
const missing = (path: string): never => refuse("not_found", `No such file or directory: ${path}`, path);
const isDirectory = (path: string): never => refuse("is_directory", `Is a directory: ${path}`, path);
const notDirectory = (path: string): never => refuse("not_directory", `Not a directory: ${path}`, path);
function checkAborted(context: Context, path?: string) {
	if (context.abortSignal?.aborted) refuse("aborted", "Operation aborted", path);
}
const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const sizeOf = (entry: Entry) => (entry.kind === "file" ? entry.size : 0);

/**
 * Small tails merge into one part, so appending rewrites each byte a logarithmic number of times and a file has a
 * logarithmic number of parts.
 */
function tailToMerge(parts: readonly StoredContent[], added: number): number {
	let at = parts.length;
	for (let merged = added; at > 0 && parts[at - 1]!.size < 2 * merged; ) merged += parts[--at]!.size;
	return at;
}

function cutParts(parts: readonly StoredContent[], size: number): StoredContent[] {
	const kept: StoredContent[] = [];
	for (let left = size, at = 0; left > 0 && at < parts.length; left -= parts[at++]!.size) {
		kept.push({ ...parts[at]!, size: Math.min(left, parts[at]!.size) });
	}
	return kept;
}

export interface Shell {
	exec(files: ChatFiles, command: string | readonly string[], options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>>;
}

interface ChatFilesOptions {
	readonly workspace: Workspace;
	readonly chat: number;
	/** The chat's version whose files from before 0.5 `moved` finds. */
	readonly version?: number;
	readonly requireActive?: (context: Context) => Promise<void>;
	readonly shell?: Shell;
}

export type TreeEntry = { readonly path: string; readonly kind: "file" | "directory"; readonly size: number; readonly mtimeMs: number };

/** What one chat sees: `/workspace`, which every chat and the user share, and its own `/attachments` and `/tmp`. */
export class ChatFiles implements ExecutionEnv {
	readonly id = "oshawott-workspace";
	cwd: string = WORKSPACE;
	readonly #options: ChatFilesOptions;
	readonly #workspace: Workspace;
	readonly #chat: number;

	constructor(options: ChatFilesOptions) {
		this.#options = options;
		this.#workspace = options.workspace;
		this.#chat = options.chat;
	}

	#resolve(path: string) {
		return resolvePath(this.cwd, path);
	}

	#stored(path: string): string | undefined {
		if (isWithin(WORKSPACE, path)) return path;
		return isWithin(TMP, path) || isWithin(ATTACHMENTS_DIR, path) ? chatRoot(this.#chat) + path : undefined;
	}

	#writable(path: string): string {
		return this.#stored(path) ?? refuse("permission_denied", `Files can only be in ${WORKSPACE}, ${ATTACHMENTS_DIR} or ${TMP}: ${path}`, path);
	}

	#shown(stored: string): string {
		const own = chatRoot(this.#chat);
		return stored.startsWith(own) ? stored.slice(own.length) : stored;
	}

	#fixed(path: string) {
		return path === "/" || (ROOTS as readonly string[]).includes(path);
	}

	async #get(tx: EntryTx, path: string): Promise<Entry | undefined> {
		if (this.#fixed(path)) return ALWAYS_THERE;
		const stored = this.#stored(path);
		return stored === undefined ? undefined : tx.get(stored);
	}

	async #existing(tx: EntryTx, path: string): Promise<Entry> {
		return await this.#get(tx, path) ?? missing(path);
	}

	async #file(tx: EntryTx, path: string): Promise<FileEntry> {
		const entry = await this.#existing(tx, path);
		return entry.kind === "file" ? entry : isDirectory(path);
	}

	async #directory(tx: EntryTx, path: string): Promise<void> {
		if ((await this.#existing(tx, path)).kind !== "directory") notDirectory(path);
	}

	async #run<T>(context: Context, path: string | undefined, work: () => Promise<T>): Promise<Result<T, FileError>> {
		try {
			checkAborted(context, path);
			await this.#options.requireActive?.(context);
			checkAborted(context, path);
			return ok(await work());
		} catch (error) {
			if (error instanceof FileError) return err(error.code === "not_found" && path ? await this.#withNewPlace(error, path) : error);
			if (context.abortSignal?.aborted) return err(new FileError("aborted", "Operation aborted", path));
			return err(new FileError("unknown", error instanceof Error ? error.message : String(error), path));
		}
	}

	async #withNewPlace(error: FileError, path: string): Promise<FileError> {
		const place = await this.moved(path).catch(() => undefined);
		return place ? new FileError("not_found", `${error.message}. This chat's files from before the shared workspace moved: it is now at ${place}`, path) : error;
	}

	/** Where a file this chat had before the shared workspace is now. */
	async moved(path: string): Promise<string | undefined> {
		if (!path.startsWith(`${WORKSPACE}/`)) return undefined;
		const relative = path.slice(WORKSPACE.length);
		const folders = this.#options.version === undefined ? undefined : await this.#workspace.importedFolders(this.#options.version);
		if (!folders) return undefined;
		const places = isWithin(ATTACHMENTS_DIR, relative) ? [relative] : folders.map((folder) => folder + relative);
		return this.#workspace.read(async (tx) => {
			for (const place of places) if (await this.#get(tx, place)) return place;
			return undefined;
		});
	}

	#info(path: string, entry: Entry): FileInfo {
		return { name: nameOf(path), path, kind: entry.kind, size: sizeOf(entry), mtimeMs: entry.mtimeMs };
	}

	#knows(file: FileEntry) {
		return file.writer === this.#chat || file.size === 0 || this.#workspace.hasSeen(this.#chat, file);
	}

	#checkOverwrite(path: string, old: FileEntry) {
		if (!isWithin(WORKSPACE, path) || this.#knows(old)) return;
		const writer = old.writer === null ? "the user" : "another chat";
		refuse("invalid", `${path} was last changed by ${writer} and you have not read that version: read it first, or write to another file`, path);
	}

	async #checkParents(tx: EntryTx, path: string) {
		this.#writable(path);
		for (let directory = parentOf(path); ; directory = parentOf(directory)) {
			const entry = await this.#get(tx, directory);
			if (entry?.kind === "directory") return;
			if (entry) notDirectory(directory);
		}
	}

	async #createParents(tx: EntryTx, path: string) {
		await this.#checkParents(tx, path);
		const root = ROOTS.find((root) => isWithin(root, path))!;
		await ensureParents(tx, this.#writable(root), this.#writable(path), this.#workspace.now());
	}

	async #checkWrite(tx: EntryTx, path: string) {
		await this.#checkParents(tx, path);
		const old = await this.#get(tx, path);
		if (old?.kind === "directory") isDirectory(path);
		if (old?.kind === "file") this.#checkOverwrite(path, old);
	}

	async #put(tx: EntryTx, path: string, parts: readonly StoredContent[], writer: number | null = this.#chat): Promise<FileEntry> {
		await this.#createParents(tx, path);
		const entry: FileEntry = {
			kind: "file", size: parts.reduce((sum, part) => sum + part.size, 0), mtimeMs: this.#workspace.now(), writer, parts,
		};
		await tx.put(this.#writable(path), entry);
		return entry;
	}

	async absolutePath(path: string, _context: Context): Promise<Result<string, FileError>> {
		return ok(this.#resolve(path));
	}

	async joinPath(parts: string[], _context: Context): Promise<Result<string, FileError>> {
		const joined = parts.filter(Boolean).join("/");
		const absolute = joined.startsWith("/");
		const normalized: string[] = [];
		for (const part of joined.split("/")) {
			if (!part || part === ".") continue;
			if (part !== "..") normalized.push(part);
			else if (normalized.length && normalized.at(-1) !== "..") normalized.pop();
			else if (!absolute) normalized.push("..");
		}
		return ok(`${absolute ? "/" : ""}${normalized.join("/")}` || ".");
	}

	async #content(target: string): Promise<{ info: FileInfo; blob: Blob; entry: FileEntry }> {
		const entry = await this.#workspace.read((tx) => this.#file(tx, target));
		this.#workspace.noteSeen(this.#chat, entry);
		return { info: this.#info(target, entry), blob: await this.#workspace.content.blobOf(entry.parts), entry };
	}

	/** The content is read lazily: read it before the file could have been replaced for a minute. */
	openContent(path: string, context: Context): Promise<Result<{ info: FileInfo; blob: Blob }, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#content(target));
	}

	/** What a panel needs to read the file itself. */
	async openedFile(path: string, context: Context): Promise<Result<OpenedFile, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, async () => {
			const { size, mtimeMs, parts } = await this.#workspace.read((tx) => this.#file(tx, target));
			return { path: target, size, mtimeMs, parts: [...parts] };
		});
	}

	async #wholeFile(target: string): Promise<Uint8Array> {
		const { blob, info } = await this.#content(target);
		if (info.size > MAX_WHOLE_FILE_BYTES) {
			refuse("invalid", `${target} is ${formatBytes(info.size)}, more than the ${formatBytes(MAX_WHOLE_FILE_BYTES)} that can be loaded at once: read a part of it, or stream it through bash`, target);
		}
		return new Uint8Array(await blob.arrayBuffer());
	}

	async readBinaryFile(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#wholeFile(target));
	}

	async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, async () => utf8KeepingBom.decode(await this.#wholeFile(target)));
	}

	async *#lines(target: string): AsyncGenerator<TextLine> {
		const { blob } = await this.#content(target);
		const decoder = new StreamDecoder();
		let open = "";
		for (let at = 0; at < blob.size; at += READ_CHUNK_BYTES) {
			const lines = (open + decoder.decode(new Uint8Array(await blob.slice(at, at + READ_CHUNK_BYTES).arrayBuffer()))).split("\n");
			open = lines.pop()!;
			for (const text of lines) yield { text, terminated: true };
		}
		open += decoder.decode();
		if (open) yield { text: open, terminated: false };
	}

	async openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
		const target = this.#resolve(path);
		const lines = this.#lines(target);
		const first = await this.#run(context, target, () => lines.next());
		if (!first.ok) return err(first.error);
		let ahead: IteratorResult<TextLine> | undefined = first.value;
		let closed = false;
		return ok({
			readLine: (ctx) => this.#run(ctx, target, async () => {
				if (closed) refuse("invalid", "Text line reader is closed", target);
				const next = ahead ?? await lines.next();
				ahead = undefined;
				return next.done ? undefined : next.value;
			}),
			close: async () => {
				closed = true;
				await lines.return(undefined);
			},
		});
	}

	async readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context): Promise<Result<string[], FileError>> {
		const maxLines = options?.maxLines ?? Infinity;
		if (maxLines <= 0) return ok([]);
		const target = this.#resolve(path);
		return this.#run(context, target, async () => {
			const lines: string[] = [];
			for await (const { text } of this.#lines(target)) if (lines.push(text) >= maxLines) break;
			return lines;
		});
	}

	async openBinaryReader(path: string, _options: { noFollow?: boolean } | undefined, context: Context): Promise<Result<BinaryReader, FileError>> {
		const target = this.#resolve(path);
		const opened = await this.#run(context, target, () => this.#content(target));
		if (!opened.ok) return err(opened.error);
		const { info, blob } = opened.value;
		let closed = false;
		const use = <T>(ctx: Context, work: () => Promise<T>) => this.#run(ctx, target, async () => {
			if (closed) refuse("invalid", "Binary reader is closed", target);
			return work();
		});
		const bytes = async (offset: number, length: number) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
		return ok({
			info: (ctx) => use(ctx, async () => ({ ...info })),
			read: (offset, length, ctx) => use(ctx, async () => {
				if (!isCount(offset) || !isCount(length)) refuse("invalid", "Offset and length must be non-negative integers", target);
				return bytes(offset, length);
			}),
			scanLines: ({ startLine, endLine }, ctx) => use(ctx, async () => {
				let scanner: LineScanner;
				try {
					scanner = new LineScanner(startLine, endLine);
				} catch (error) {
					return refuse("invalid", error instanceof Error ? error.message : String(error), target);
				}
				for (let at = 0; at < blob.size; at += READ_CHUNK_BYTES) {
					checkAborted(ctx, target);
					scanner.push(await bytes(at, READ_CHUNK_BYTES));
				}
				return scanner.finish();
			}),
			close: async () => {
				closed = true;
			},
		});
	}

	/** Creates or replaces the file at once: a reader sees the old content or all of the new. */
	async save(path: string, source: ContentSource, context: Context): Promise<Result<FileInfo, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, async () => {
			await this.#workspace.read((tx) => this.#checkWrite(tx, target));
			return this.#workspace.writeContent(source, context.abortSignal, async (tx, parts) => {
				await this.#checkWrite(tx, target);
				return this.#info(target, await this.#put(tx, target, parts));
			});
		});
	}

	async writeFile(path: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
		const saved = await this.save(path, bytesOf(content), context);
		return saved.ok ? ok(undefined) : err(saved.error);
	}

	async appendFile(path: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
		const target = this.#resolve(path);
		const tail = bytesOf(content);
		return this.#run(context, target, async () => {
			for (let done = false; !done; ) {
				const old = await this.#workspace.read(async (tx) => {
					await this.#checkParents(tx, target);
					const entry = await this.#get(tx, target);
					return entry?.kind === "directory" ? isDirectory(target) : entry;
				});
				const parts = old?.parts ?? [];
				const mergeAt = tailToMerge(parts, tail.length);
				const merged = parts.slice(mergeAt);
				const source = merged.length ? new Blob([await this.#workspace.content.blobOf(merged), tail as Uint8Array<ArrayBuffer>]) : tail;
				done = await this.#workspace.writeContent(source, context.abortSignal, async (tx, added) => {
					const current = await this.#get(tx, target);
					const unchanged = current?.kind === "file" ? old && versionOf(current) === versionOf(old) : !current && !old;
					if (!unchanged) return false;
					await this.#put(tx, target, [...parts.slice(0, mergeAt), ...added], old && !this.#knows(old) ? old.writer : this.#chat);
					return true;
				});
			}
		});
	}

	async truncateFile(path: string, size: number, context: Context): Promise<Result<void, FileError>> {
		const target = this.#resolve(path);
		if (!isCount(size)) return err(new FileError("invalid", "File size must be a non-negative safe integer", target));
		return this.#run(context, target, async () => {
			const old = await this.#workspace.read((tx) => this.#file(tx, target));
			const added = size - old.size;
			if (added > MAX_WHOLE_FILE_BYTES) refuse("invalid", `Cannot extend a file by ${formatBytes(added)} at once`, target);
			await this.#workspace.writeContent(new Uint8Array(Math.max(added, 0)), context.abortSignal, async (tx, zeros) => {
				const current = await this.#file(tx, target);
				if (added < 0) this.#checkOverwrite(target, current);
				await this.#put(tx, target, [...cutParts(current.parts, size), ...zeros]);
			});
		});
	}

	async flushFile(path: string, context: Context): Promise<Result<void, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, async () => { await this.#workspace.read((tx) => this.#file(tx, target)); });
	}

	async flushDir(path: string, context: Context): Promise<Result<void, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#workspace.read((tx) => this.#directory(tx, target)));
	}

	async #checkPlace(tx: EntryTx, source: string, from: Entry, destination: string) {
		if (this.#fixed(source) || this.#fixed(destination)) refuse("permission_denied", `Cannot replace or move ${this.#fixed(source) ? source : destination}`, source);
		if (isWithin(source, destination)) refuse("invalid", `Cannot put ${source} into itself`, destination);
		await this.#directory(tx, parentOf(destination));
		this.#writable(destination);
		const to = await this.#get(tx, destination);
		if (to?.kind === "directory" && from.kind === "file") isDirectory(destination);
		if (to?.kind === "file" && from.kind === "directory") notDirectory(destination);
		if (to?.kind === "directory" && (await tx.children(this.#writable(destination))).length > 0) refuse("invalid", `Directory not empty: ${destination}`, destination);
		if (to?.kind === "file") this.#checkOverwrite(destination, to);
	}

	async renameFile(sourcePath: string, destinationPath: string, context: Context): Promise<Result<void, FileError>> {
		const source = this.#resolve(sourcePath);
		const destination = this.#resolve(destinationPath);
		return this.#run(context, source, () => this.#workspace.write(async (tx) => {
			const from = await this.#existing(tx, source);
			if (source === destination) return;
			await this.#checkPlace(tx, source, from, destination);
			await moveTree(tx, this.#writable(source), this.#writable(destination));
		}));
	}

	async copyFile(sourcePath: string, destinationPath: string, context: Context): Promise<Result<void, FileError>> {
		const source = this.#resolve(sourcePath);
		const destination = this.#resolve(destinationPath);
		return this.#run(context, source, async () => {
			const bytes = await this.#workspace.read(async (tx) => {
				await this.#existing(tx, source);
				return (await filesOf(tx, this.#writable(source))).reduce((sum, file) => sum + file.size, 0);
			});
			await this.#workspace.makeRoom(bytes);
			await this.#workspace.write(async (tx) => {
				const from = await this.#existing(tx, source);
				await this.#checkPlace(tx, source, from, destination);
				await copyTree(tx, this.#writable(source), this.#writable(destination), this.#chat, this.#workspace.now());
			});
		});
	}

	async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#workspace.read(async (tx) => this.#info(target, await this.#existing(tx, target))));
	}

	async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#workspace.read(async (tx) => (await this.#get(tx, target)) !== undefined));
	}

	async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
		const info = await this.fileInfo(path, context);
		return info.ok ? ok(info.value.path) : err(info.error);
	}

	async listDir(path: string, context: Context): Promise<Result<FileInfo[], FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#workspace.read(async (tx) => {
			await this.#directory(tx, target);
			if (target === "/") return ROOTS.map((root) => this.#info(root, ALWAYS_THERE));
			return (await tx.children(this.#writable(target))).map(([path, entry]) => this.#info(this.#shown(path), entry)).sort((a, b) => byName(a.name, b.name));
		}));
	}

	async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
		const listed = await this.listDir(path, context);
		if (!listed.ok) return err(listed.error);
		const target = this.#resolve(path);
		const paths = listed.value.map((info) => info.path);
		let next = 0;
		let closed = false;
		return ok({
			next: (maxEntries, ctx) => this.#run(ctx, target, async () => {
				if (closed) refuse("invalid", "Directory reader is closed", target);
				if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) refuse("invalid", "maxEntries must be a positive integer", target);
				return this.#workspace.read(async (tx) => {
					const entries: FileInfo[] = [];
					while (next < paths.length && entries.length < maxEntries) {
						const path = paths[next++]!;
						const entry = await this.#get(tx, path);
						if (entry) entries.push(this.#info(path, entry));
					}
					return { entries, done: next >= paths.length };
				});
			}),
			close: async () => {
				closed = true;
			},
		});
	}

	/** Paths are relative to `path`. */
	async listTree(path: string, context: Context): Promise<Result<TreeEntry[], FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, async () => {
			const found = await this.#workspace.read(async (tx) => {
				await this.#directory(tx, target);
				if (target !== "/") return tx.below(this.#writable(target));
				const trees: (readonly [string, Entry])[] = [];
				for (const root of ROOTS) trees.push([root, ALWAYS_THERE], ...await tx.below(this.#writable(root)));
				return trees;
			});
			checkAborted(context, target);
			return found.map(([stored, entry]) => {
				const path = this.#shown(stored).slice(prefixOf(target).length);
				return { parts: path.split("/"), entry: { path, kind: entry.kind, size: sizeOf(entry), mtimeMs: entry.mtimeMs } };
			}).sort((a, b) => bySegments(a.parts, b.parts)).map(({ entry }) => entry);
		});
	}

	async listFiles(path: string, options: ListFilesOptions | undefined, context: Context): Promise<Result<FileListing, FileError>> {
		const target = this.#resolve(path);
		const maxEntries = options?.maxEntries ?? 50_000;
		const maxBytes = options?.maxBytes ?? 4 * 1024 * 1024;
		const timeoutMs = options?.timeoutMs ?? 10_000;
		if (!isCount(maxEntries) || !isCount(maxBytes) || maxBytes > 15.9 * 1024 * 1024 || !isCount(timeoutMs)) {
			return err(new FileError("invalid", "Invalid listing bounds", target));
		}
		const skip = new Set([".git", ...(options?.exclude ?? [])]);
		const hidden = options?.hidden ?? true;
		const deadline = performance.now() + timeoutMs;
		const listed = await this.listTree(target, context);
		if (!listed.ok) return err(listed.error);
		const entries: FileListEntry[] = [];
		let bytes = 0;
		if (performance.now() >= deadline) return ok({ entries, truncated: true });
		for (const entry of listed.value) {
			if (performance.now() >= deadline) return ok({ entries, truncated: true });
			if (entry.path.split("/").some((name) => skip.has(name) || (!hidden && name.startsWith(".")))) continue;
			const cost = encoder.encode(entry.path).length + 2;
			if (entries.length >= maxEntries || bytes + cost > maxBytes) return ok({ entries, truncated: true });
			entries.push({ path: entry.path, kind: entry.kind });
			bytes += cost;
		}
		return ok({ entries, truncated: false });
	}

	async watch(): Promise<Result<FileWatcher, FileError>> {
		return err(new FileError("not_supported", "This file system does not report changes"));
	}

	async createDir(path: string, options: { recursive?: boolean } | undefined, context: Context): Promise<Result<void, FileError>> {
		const target = this.#resolve(path);
		const recursive = options?.recursive ?? true;
		return this.#run(context, target, () => this.#workspace.write(async (tx) => {
			const entry = await this.#get(tx, target);
			if (entry?.kind === "directory" && recursive) return;
			if (entry) refuse("invalid", `File exists: ${target}`, target);
			if (recursive) await this.#createParents(tx, target);
			else await this.#directory(tx, parentOf(target));
			await tx.put(this.#writable(target), { kind: "directory", mtimeMs: this.#workspace.now() });
		}));
	}

	/** What a chat deletes from the workspace goes to the trash, where the user can restore it. */
	async remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined, context: Context): Promise<Result<void, FileError>> {
		const target = this.#resolve(path);
		return this.#run(context, target, () => this.#workspace.write(async (tx) => {
			const entry = await this.#get(tx, target);
			if (!entry) return options?.force ? undefined : missing(target);
			if (this.#fixed(target)) refuse("permission_denied", `Cannot remove ${target}`, target);
			if (entry.kind === "directory" && !options?.recursive) isDirectory(target);
			const stored = this.#writable(target);
			if (isWithin(WORKSPACE, target)) await trashTree(tx, stored, this.#workspace.now());
			else await removeTree(tx, stored);
		}));
	}

	async createTempDir(prefix: string | undefined, context: Context): Promise<Result<string, FileError>> {
		const dir = `${TMP}/${(prefix ?? "tmp-").replace(/\//g, "-")}${crypto.randomUUID().slice(0, 8)}`;
		const created = await this.createDir(dir, { recursive: true }, context);
		return created.ok ? ok(dir) : err(created.error);
	}

	async createTempFile(options: { prefix?: string; suffix?: string } | undefined, context: Context): Promise<Result<string, FileError>> {
		const file = `${TMP}/${options?.prefix ?? "tmp-"}${crypto.randomUUID()}${options?.suffix ?? ""}`;
		const written = await this.writeFile(file, "", context);
		return written.ok ? ok(file) : err(written.error);
	}

	async exec(command: string | readonly string[], options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
		return this.#options.shell?.exec(this, command, options, context) ?? err(new ExecutionError("shell_unavailable", "There is no shell here."));
	}

	async cleanup(_context: Context): Promise<void> {}
}

export function chatFiles(api: ToolExecutionApi): ChatFiles {
	if (!(api.env instanceof ChatFiles)) throw new Error("This chat has no files.");
	return api.env;
}
