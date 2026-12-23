import { Bash, type ExecResult } from "@everruns/bashkit-wasm";
import { commands } from "./commands.ts";
import { ShellFileSystem, type ShellFiles } from "./file-system.ts";

export interface BashRequest {
	readonly command: string;
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
	readonly timeoutMs: number;
}
export type OutputStream = "stdout" | "stderr";
export interface BashHooks {
	readonly output: (stream: OutputStream, bytes: Uint8Array) => void;
	readonly signal?: AbortSignal;
}
export type BashResult = { readonly exitCode: number } | { readonly failure: "timeout" | "aborted" | "unknown"; readonly message: string };

const encoder = new TextEncoder();

export function failureOf(error: unknown): BashResult {
	const message = (error instanceof Error ? error.message : String(error)).replace(/^resource limit exceeded: /, "");
	if (error instanceof WebAssembly.RuntimeError) {
		return { failure: "unknown", message: "The shell ran out of memory. Work on less at once: stream large files with `cat FILE | awk …`, and still larger ones with tools.read_text in a codemode script." };
	}
	if (message.includes("execution timeout")) return { failure: "timeout", message };
	if (message.includes("cancelled")) return { failure: "aborted", message };
	if (message.includes("aggregate input bytes")) {
		return { failure: "unknown", message: "The commands of one call can read 100 MB in all, and these read more. `cat FILE | awk …` takes much more, " +
			"and head, tail and wc any size, given the FILE instead of a pipe. Otherwise split the work over several calls." };
	}
	if (message.includes("work units")) {
		return { failure: "unknown", message: "This is more work than one call may do. Split it over several calls, a part of the file each: `tail -n +START FILE | head -n COUNT | …`." };
	}
	if (message.includes("intermediate bytes")) {
		return { failure: "unknown", message: "A loop, a { group } or $(…) can hold 32 MB of output: redirect each command inside it to a file instead (>> FILE), or make it print less." };
	}
	return { failure: "unknown", message: `Shell limit exceeded: ${message}` };
}

/** Needs `initBashkit`. A command that runs out of memory leaves that instance unusable. */
export async function runBash({ command, cwd, env, timeoutMs }: BashRequest, files: ShellFiles, { output, signal }: BashHooks): Promise<BashResult> {
	const say = (line: string) => output("stderr", encoder.encode(`${line}\n`));
	const fs = new ShellFileSystem(files);
	const bash = new Bash({ cwd, env: { ...env }, timeoutMs, fs, profile: "interactive", commands: commands(fs) });
	let result: BashResult;
	try {
		const { exitCode, stdoutTruncated, stderrTruncated }: ExecResult = await bash.execute(command, {
			stdout: (bytes) => output("stdout", bytes),
			stderr: (bytes) => output("stderr", bytes),
			signal,
		});
		if (stdoutTruncated || stderrTruncated) say(`[${stdoutTruncated ? "stdout" : "stderr"} was cut at 10 MiB: redirect it to a file to keep all of it.]`);
		result = { exitCode };
	} catch (error) {
		const syntaxError = /parse error.*/s.exec(String(error))?.[0];
		if (syntaxError) {
			say(`bash: ${syntaxError}`);
			result = { exitCode: 2 };
		} else result = failureOf(error);
	}
	await fs.finish();
	for (const lost of fs.lostAppends) say(`bash: ${lost}`);
	return fs.lostAppends.length && "exitCode" in result ? { exitCode: result.exitCode || 1 } : result;
}
