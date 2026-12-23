import type { CommandCallback, CommandContext } from "@everruns/bashkit-wasm";
import { nameOf, parentOf, resolvePath } from "../../lib/workspace-path.ts";
import type { ShellFileSystem } from "./file-system.ts";

const CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 10;
const encoder = new TextEncoder();

type Chunks = AsyncIterable<Uint8Array>;
type Unit = "lines" | "bytes";

class UsageError extends Error {}

interface Syntax {
	readonly flags: string;
	/** Options that take a value; with `n` among them, `-5` means `-n 5`. */
	readonly values?: string;
	readonly long: Readonly<Record<string, string>>;
}

/** A repeated option moves to the end of `options`: for those that exclude each other the last one counts. */
function parse(argv: readonly string[], { flags, values = "", long }: Syntax) {
	const options = new Map<string, string>();
	const files: string[] = [];
	const rest = [...argv];
	const unsupported = (option: string): never => {
		const known = [...flags, ...values].map((letter) => `-${letter}`).join(" ");
		throw new UsageError(`unsupported option ${option} (supported: ${known})`);
	};
	const set = (letter: string, value = "") => {
		options.delete(letter);
		options.set(letter, value);
	};
	const next = (option: string) => {
		if (!rest.length) throw new UsageError(`option ${option} requires a value`);
		return rest.shift();
	};
	while (rest.length) {
		const arg = rest.shift()!;
		if (arg === "--") files.push(...rest.splice(0));
		else if (arg.startsWith("--")) {
			const equals = arg.indexOf("=");
			const word = equals < 0 ? arg.slice(2) : arg.slice(2, equals);
			const letter = Object.hasOwn(long, word) ? long[word]! : unsupported(arg);
			if (values.includes(letter)) set(letter, equals < 0 ? next(arg) : arg.slice(equals + 1));
			else if (equals < 0) set(letter);
			else unsupported(arg);
		} else if (values.includes("n") && /^-\d+$/.test(arg)) set("n", arg.slice(1));
		else if (arg.startsWith("-") && arg !== "-") {
			for (let at = 1; at < arg.length; at++) {
				const letter = arg[at]!;
				if (values.includes(letter)) {
					set(letter, arg.slice(at + 1) || next(`-${letter}`));
					break;
				}
				if (flags.includes(letter)) set(letter);
				else unsupported(`-${letter}`);
			}
		} else files.push(arg);
	}
	return { options, files };
}

const SCALE: Readonly<Record<string, number>> = {
	"": 1, b: 512, kB: 1000, k: 1024, K: 1024, KiB: 1024, MB: 1000 ** 2, M: 1024 ** 2, MiB: 1024 ** 2, GB: 1000 ** 3, G: 1024 ** 3, GiB: 1024 ** 3,
};

function amountOf(options: ReadonlyMap<string, string>): { unit: Unit; sign: string; count: number } {
	const [letter, text] = [...options].findLast(([letter]) => letter === "n" || letter === "c") ?? ["n", "10"];
	const unit = letter === "n" ? "lines" : "bytes";
	const [, sign, digits, suffix] = /^([+-]?)(\d+)([a-zA-Z]*)$/.exec(text) ?? [];
	const scale = suffix !== undefined && Object.hasOwn(SCALE, suffix) ? SCALE[suffix]! : undefined;
	if (scale === undefined) throw new UsageError(`invalid number of ${unit}: '${text}'`);
	return { unit, sign: sign!, count: Number(digits) * scale };
}

async function* chunksOf(blob: Blob): AsyncGenerator<Uint8Array> {
	for (let at = 0; at < blob.size; at += CHUNK_BYTES) yield new Uint8Array(await blob.slice(at, at + CHUNK_BYTES).arrayBuffer());
}

/** Where the first `left` units of `chunk` end, and how many it was short of. */
function advance(chunk: Uint8Array, unit: Unit, left: number): { end: number; left: number } {
	if (unit === "bytes") {
		const end = Math.min(left, chunk.length);
		return { end, left: left - end };
	}
	let end = 0;
	for (; left > 0; left--) {
		const newline = chunk.indexOf(NEWLINE, end);
		if (newline < 0) return { end: chunk.length, left };
		end = newline + 1;
	}
	return { end, left };
}

async function* take(chunks: Chunks, unit: Unit, count: number): AsyncGenerator<Uint8Array> {
	if (!count) return;
	for await (const chunk of chunks) {
		const { end, left } = advance(chunk, unit, count);
		yield chunk.subarray(0, end);
		if (!left) return;
		count = left;
	}
}

async function* skip(chunks: Chunks, unit: Unit, count: number): AsyncGenerator<Uint8Array> {
	for await (const chunk of chunks) {
		const { end, left } = advance(chunk, unit, count);
		count = left;
		if (end < chunk.length) yield chunk.subarray(end);
	}
}

async function startOfLast(blob: Blob, unit: Unit, count: number): Promise<number> {
	if (unit === "bytes") return Math.max(0, blob.size - count);
	if (!count) return blob.size;
	const lastByte = blob.size - 1;
	for (let end = blob.size; end > 0; end -= CHUNK_BYTES) {
		const start = Math.max(0, end - CHUNK_BYTES);
		const chunk = new Uint8Array(await blob.slice(start, end).arrayBuffer());
		for (let at = chunk.length; at > 0 && (at = chunk.lastIndexOf(NEWLINE, at - 1)) >= 0; ) {
			if (start + at !== lastByte && --count === 0) return start + at + 1;
		}
	}
	return 0;
}

interface Input {
	readonly name: string;
	/** Absent for standard input. */
	readonly blob?: Blob;
	readonly chunks: Chunks;
}

/** One call of a command: its input, output and status. */
class Call {
	readonly #context: CommandContext;
	readonly files: ShellFileSystem;
	exitCode = 0;

	constructor(context: CommandContext, files: ShellFileSystem) {
		this.#context = context;
		this.files = files;
	}

	resolve(name: string) {
		return resolvePath(this.#context.cwd, name);
	}

	write(output: Uint8Array | string): Promise<void> {
		return this.#context.stdout.write(typeof output === "string" ? encoder.encode(output) : output);
	}

	async writeAll(chunks: Chunks) {
		for await (const chunk of chunks) await this.write(chunk);
	}

	async fail(message: string) {
		this.exitCode = 1;
		await this.#context.stderr.write(encoder.encode(`${this.#context.name}: ${message}\n`));
	}

	async #blob(path: string): Promise<Blob> {
		if (path === "/dev/null") return new Blob();
		// Process substitution puts its files in /dev/fd, which Bashkit keeps in memory.
		return path.startsWith("/dev/") ? new Blob([this.#context.fs.readFileBytes(path) as Uint8Array<ArrayBuffer>]) : this.files.open(path);
	}

	async open(name: string): Promise<Input> {
		const path = this.resolve(name);
		if (name === "-" || path === "/dev/stdin") return { name, chunks: this.#context.stdin };
		const blob = await this.#blob(path);
		return { name, blob, chunks: chunksOf(blob) };
	}

	async *inputs(names: readonly string[], failure = (name: string, { message }: NodeJS.ErrnoException) => `${name}: ${message}`): AsyncGenerator<Input> {
		for (const name of names.length ? names : ["-"]) {
			const input = await this.open(name).catch((error: NodeJS.ErrnoException) => this.fail(failure(name, error)));
			if (input) yield input;
		}
	}
}

/** What `cat -v` shows for each byte, except the tab and the newline. */
const VISIBLE = Array.from({ length: 256 }, (_, byte) => {
	const low = byte & 127;
	return encoder.encode((byte > 127 ? "M-" : "") + (low < 32 ? `^${String.fromCharCode(low + 64)}` : low === 127 ? "^?" : String.fromCharCode(low)));
});
const CAT: Syntax = {
	flags: "nbsETAvetu",
	long: { number: "n", "number-nonblank": "b", "squeeze-blank": "s", "show-ends": "E", "show-tabs": "T", "show-all": "A", "show-nonprinting": "v" },
};

async function cat(call: Call, argv: readonly string[]) {
	const { options, files } = parse(argv, CAT);
	const has = (letters: string) => [...letters].some((letter) => options.has(letter));
	const visible = has("vAet");
	const tabs = has("TAt");
	const ends = has("EAe");
	const squeeze = has("s");
	const nonBlank = has("b");
	const numbered = has("nb");
	const verbatim = !(visible || tabs || ends || squeeze || numbered);
	let line = 0;
	let lineStart = true;
	let afterBlank = false;
	for await (const input of call.inputs(files)) {
		for await (const chunk of input.chunks) {
			if (verbatim) {
				await call.write(chunk);
				continue;
			}
			const out: number[] = [];
			for (const byte of chunk) {
				if (lineStart) {
					const blank = byte === NEWLINE;
					if (blank && afterBlank && squeeze) continue;
					afterBlank = blank;
					if (numbered && !(blank && nonBlank)) out.push(...encoder.encode(`${String(++line).padStart(6)}\t`));
				}
				lineStart = byte === NEWLINE;
				if (lineStart && ends) out.push(36, byte);
				else if (byte === 9 && tabs) out.push(94, 73);
				else if (visible && byte !== 9 && !lineStart) out.push(...VISIBLE[byte]!);
				else out.push(byte);
			}
			await call.write(Uint8Array.from(out));
		}
	}
}

const ENDS: Syntax = {
	flags: "qv",
	values: "nc",
	long: { lines: "n", bytes: "c", quiet: "q", silent: "q", verbose: "v" },
};

const headOrTail = (part: (input: Input, amount: ReturnType<typeof amountOf>) => Promise<Chunks>) => async (call: Call, argv: readonly string[]) => {
	const { options, files } = parse(argv, ENDS);
	const amount = amountOf(options);
	const [headers] = [...options].findLast(([letter]) => letter === "q" || letter === "v") ?? [files.length > 1 ? "v" : "q"];
	const cannot = (name: string, { code, message }: NodeJS.ErrnoException) =>
		code === "EISDIR" ? `error reading '${name}': ${message}` : `cannot open '${name}' for reading: ${message}`;
	let gap = "";
	for await (const input of call.inputs(files, cannot)) {
		if (headers === "v") await call.write(`${gap}==> ${input.name === "-" ? "standard input" : input.name} <==\n`);
		gap = "\n";
		await call.writeAll(await part(input, amount));
	}
};

/** Counting from the end needs all of standard input, of which Bashkit lets a command read 100 MB. */
async function wholeOf({ blob, chunks }: Input): Promise<Blob> {
	if (blob) return blob;
	const parts: BlobPart[] = [];
	for await (const chunk of chunks) parts.push(chunk as Uint8Array<ArrayBuffer>);
	return new Blob(parts);
}

const head = headOrTail(async (input, { unit, sign, count }) => {
	if (sign !== "-") return take(input.chunks, unit, count);
	const blob = await wholeOf(input);
	return chunksOf(blob.slice(0, await startOfLast(blob, unit, count)));
});

const tail = headOrTail(async (input, { unit, sign, count }) => {
	if (sign === "+") return skip(input.chunks, unit, Math.max(0, count - 1));
	const blob = await wholeOf(input);
	return chunksOf(blob.slice(await startOfLast(blob, unit, count)));
});

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u;
const NO_WIDTH = /[\p{M}\p{C}]/u;
const WC: Syntax = { flags: "lwmcL", long: { lines: "l", words: "w", chars: "m", bytes: "c", "max-line-length": "L" } };
type Counts = Record<"l" | "w" | "m" | "c" | "L", number>;
const noCounts = (): Counts => ({ l: 0, w: 0, m: 0, c: 0, L: 0 });

async function count({ blob, chunks }: Input, columns: readonly (keyof Counts)[]): Promise<Counts> {
	const counts = noCounts();
	const needs = (column: keyof Counts) => columns.includes(column);
	if (blob && columns.every((column) => column === "c")) return { ...counts, c: blob.size };
	const decoder = new TextDecoder();
	const perByte = needs("w") || needs("m");
	let inWord = false;
	let width = 0;
	for await (const chunk of chunks) {
		counts.c += chunk.length;
		if (needs("l")) for (let at = -1; (at = chunk.indexOf(NEWLINE, at + 1)) >= 0; ) counts.l++;
		if (perByte) {
			for (const byte of chunk) {
				if ((byte & 0xc0) !== 0x80) counts.m++;
				const space = byte === 32 || (byte >= 9 && byte <= 13);
				if (!space && !inWord) counts.w++;
				inWord = !space;
			}
		}
		if (needs("L")) {
			for (const character of decoder.decode(chunk, { stream: true })) {
				if (character === "\n" || character === "\r" || character === "\f") width = 0;
				else if (character === "\t") width += 8 - width % 8;
				else if (character >= " " && character <= "~") width++;
				else width += WIDE.test(character) ? 2 : NO_WIDTH.test(character) ? 0 : 1;
				if (width > counts.L) counts.L = width;
			}
		}
	}
	return counts;
}

async function wc(call: Call, argv: readonly string[]) {
	const { options, files } = parse(argv, WC);
	const columns = (["l", "w", "m", "c", "L"] as const).filter((column) => (options.size ? options.has(column) : "lwc".includes(column)));
	const rows: { counts: Counts; name: string }[] = [];
	const total = noCounts();
	let fileBytes = 0;
	let sizesUnknown = false;
	const failure = (name: string, { code, message }: NodeJS.ErrnoException) => {
		if (code === "EISDIR") {
			rows.push({ counts: noCounts(), name });
			sizesUnknown = true;
		}
		return `${name}: ${message}`;
	};
	for await (const input of call.inputs(files, failure)) {
		const counts = await count(input, columns);
		rows.push({ counts, name: files.length ? input.name : "" });
		if (input.blob) fileBytes += input.blob.size;
		else sizesUnknown = true;
		for (const column of columns) total[column] = column === "L" ? Math.max(total.L, counts.L) : total[column] + counts[column];
	}
	const alone = files.length < 2 && columns.length === 1;
	if (files.length > 1) rows.push({ counts: total, name: "total" });
	const width = alone ? 1 : Math.max(String(fileBytes).length, sizesUnknown ? 7 : 1);
	await call.write(rows.map(({ counts, name }) =>
		`${columns.map((column) => String(counts[column]).padStart(width)).join(" ")}${name && ` ${name}`}\n`).join(""));
}

/** Bashkit's own `touch` needs to set times, which a `HostFileSystem` cannot. */
async function touch(call: Call, argv: readonly string[]) {
	const { options, files } = parse(argv, { flags: "c", long: { "no-create": "c" } });
	if (!files.length) throw new UsageError("missing file operand");
	for (const name of files) {
		const path = call.resolve(name);
		try {
			const found = (await call.files.readDir(parentOf(path))).find((entry) => entry.name === nameOf(path));
			if (found ? found.type === "file" : !options.has("c")) await call.files.append(path, new Uint8Array());
		} catch (error) {
			await call.fail(`cannot touch '${name}': ${(error as Error).message}`);
		}
	}
}

const isBrokenPipe = (error: unknown) => /broken pipe/i.test(String(error));

export function commands(files: ShellFileSystem): Record<string, CommandCallback> {
	return Object.fromEntries(Object.entries({ cat, head, tail, wc, touch }).map(([name, run]) => [name, async (context: CommandContext) => {
		const call = new Call(context, files);
		try {
			await run(call, context.argv);
		} catch (error) {
			if (isBrokenPipe(error)) return 0;
			await call.fail(error instanceof Error ? error.message.replace(/^io error: /, "") : String(error));
		}
		return call.exitCode;
	}]));
}
