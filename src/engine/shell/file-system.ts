import type { FileError, FileErrorCode } from "@earendil-works/pi-durable/env";
import type { HostDirent, HostFileSystem, HostStat } from "@everruns/bashkit-wasm";
import { formatBytes } from "../../lib/bytes.ts";
import { MAX_WHOLE_FILE_BYTES } from "../../lib/file-limits.ts";
import { Serial } from "../../lib/serial.ts";

const COLLECTED_BYTES = 4 * 1024 * 1024;

export interface ShellEntry {
	readonly name: string;
	readonly kind: "file" | "directory";
	readonly size: number;
	readonly mtimeMs: number;
}

/** The files a command works on, by absolute path. Failures reject with a `FileError`. */
export interface ShellFiles {
	stat(path: string): Promise<ShellEntry>;
	list(path: string): Promise<ShellEntry[]>;
	open(path: string): Promise<Blob>;
	write(path: string, bytes: Uint8Array): Promise<void>;
	append(path: string, bytes: Uint8Array): Promise<void>;
	mkdir(path: string, recursive: boolean): Promise<void>;
	remove(path: string, recursive: boolean): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	copy(from: string, to: string): Promise<void>;
}

const ERRNO: Partial<Record<FileErrorCode, string>> = { not_found: "ENOENT", not_directory: "ENOTDIR", is_directory: "EISDIR" };
// Bashkit repeats an operation that failed without a code.
const errno = (message: string, code = "EACCES") => Object.assign(new Error(message), { code });

function errnoOf(error: unknown): Error {
	const { code, message, path } = error as FileError;
	return errno(path ? message.replace(`: ${path}`, "") : message, ERRNO[code]);
}

const statOf = ({ kind, size, mtimeMs }: Omit<ShellEntry, "name">): HostStat =>
	// Every file may be executed: `chmod +x` has nowhere to go, and `./script.sh` must run after it.
	({ type: kind === "file" ? "file" : "dir", size, mtimeMs, mode: 0o755 });

function joined(chunks: readonly Uint8Array[], size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	return bytes;
}

interface Tail {
	readonly chunks: Uint8Array[];
	collected: number;
	size: number;
}

/** Bashkit appends redirected output 4 KiB at a time and asks for the file before each: `#tails` answers and collects. */
export class ShellFileSystem implements HostFileSystem {
	readonly #files: ShellFiles;
	readonly #tails = new Map<string, Tail>();
	readonly #inOrder = new Serial();
	/** Appends that failed after the command that made them had gone on. */
	readonly lostAppends: string[] = [];

	constructor(files: ShellFiles) {
		this.#files = files;
	}

	#run<T>(work: () => Promise<T>): Promise<T> {
		return this.#inOrder.run(() => work().catch((error: unknown) => {
			throw errnoOf(error);
		}));
	}

	async #appendTail(path: string, tail: Tail) {
		const bytes = joined(tail.chunks.splice(0), tail.collected);
		tail.collected = 0;
		if (bytes.length) await this.#files.append(path, bytes);
	}

	async #appendTails() {
		for (const [path, tail] of this.#tails) {
			await this.#appendTail(path, tail).catch((error: unknown) => this.lostAppends.push(`${path}: ${errnoOf(error).message}`));
		}
		this.#tails.clear();
	}

	#settled<T>(work: () => Promise<T>): Promise<T> {
		return this.#run(async () => {
			await this.#appendTails();
			return work();
		});
	}

	finish(): Promise<void> {
		return this.#settled(async () => {});
	}

	open(path: string): Promise<Blob> {
		return this.#settled(() => this.#files.open(path));
	}

	async read(path: string): Promise<Uint8Array> {
		const blob = await this.open(path);
		if (blob.size > MAX_WHOLE_FILE_BYTES) {
			throw errno(`the file is ${formatBytes(blob.size)}, more than the ${formatBytes(MAX_WHOLE_FILE_BYTES)} this can load at once. ` +
				"Pipe it with `cat FILE | …`: grep and most others then take up to 100 MB, awk much more; " +
				"`head`, `tail` and `wc` take a FILE of any size. Or use tools.read_text in a codemode script");
		}
		return new Uint8Array(await blob.arrayBuffer());
	}

	write(path: string, content: Uint8Array): Promise<void> {
		const size = content.length;
		return this.#settled(async () => {
			await this.#files.write(path, content);
			this.#tails.set(path, { chunks: [], collected: 0, size });
		});
	}

	append(path: string, content: Uint8Array): Promise<void> {
		return this.#run(async () => {
			const tail = this.#tails.get(path);
			if (!tail) {
				await this.#files.append(path, content);
				this.#tails.set(path, { chunks: [], collected: 0, size: (await this.#files.stat(path)).size });
				return;
			}
			tail.chunks.push(content);
			tail.collected += content.length;
			tail.size += content.length;
			if (tail.collected < COLLECTED_BYTES) return;
			await this.#appendTail(path, tail).catch((error: unknown) => {
				this.#tails.delete(path);
				throw error;
			});
		});
	}

	stat(path: string): Promise<HostStat> {
		return this.#run(async () => {
			const tail = this.#tails.get(path);
			return statOf(tail ? { kind: "file", size: tail.size, mtimeMs: Date.now() } : await this.#files.stat(path));
		});
	}

	exists(path: string): Promise<boolean> {
		return this.stat(path).then(() => true, (error: { code?: string }) => {
			if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
			throw error;
		});
	}

	readDir(path: string): Promise<HostDirent[]> {
		return this.#settled(async () => (await this.#files.list(path)).map((entry) => ({ name: entry.name, ...statOf(entry) })));
	}

	mkdir(path: string, recursive: boolean): Promise<void> {
		return this.#settled(() => this.#files.mkdir(path, recursive));
	}

	remove(path: string, recursive: boolean): Promise<void> {
		return this.#settled(async () => {
			const emptyDirectory = !recursive && (await this.#files.stat(path)).kind === "directory" && !(await this.#files.list(path)).length;
			await this.#files.remove(path, recursive || emptyDirectory);
		});
	}

	rename(from: string, to: string): Promise<void> {
		return this.#settled(() => this.#files.rename(from, to));
	}

	copy(from: string, to: string): Promise<void> {
		return this.#settled(() => this.#files.copy(from, to));
	}
}
