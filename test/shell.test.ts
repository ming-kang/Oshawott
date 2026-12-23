import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { before, test } from "node:test";
import { initBashkit } from "@everruns/bashkit-wasm";
import { getOrThrow, type ShellExecOptions } from "@earendil-works/pi-durable/env";
import { runBash } from "../src/engine/shell/run.ts";
import { createShell } from "../src/engine/shell/shell.ts";
import { ChatFiles } from "../src/engine/workspace/chat-files.ts";
import type { Context } from "../src/lib/chord.ts";
import { openWorkspace } from "./support/files.ts";
import { context } from "./support/world.ts";

before(() => initBashkit(readFileSync(createRequire(import.meta.url).resolve("@everruns/bashkit-wasm/bashkit_wasm_bg.wasm"))));

async function openShell(limit?: number) {
	const workspace = await openWorkspace({ limit });
	const shell = createShell(runBash);
	const files = new ChatFiles({ workspace, chat: 1, shell });
	const execute = async (command: string, options?: ShellExecOptions, ctx = context) => {
		const out = { stdout: "", stderr: "" };
		const result = await files.exec(command, { ...options, onOutput: (text, _context, { stream }) => { out[stream] += text; } }, ctx);
		return { ...out, result };
	};
	const bash = async (command: string, options?: ShellExecOptions) => {
		const { result, ...out } = await execute(command, options);
		return { ...out, exitCode: getOrThrow(result).exitCode };
	};
	const text = async (path: string) => getOrThrow(await files.readTextFile(path, context));
	return { workspace, files, execute, bash, text };
}

test("bash changes the chat's files as a shell would", async () => {
	const { files, bash, text } = await openShell();
	assert.deepEqual(await bash("mkdir -p a/b && echo one > a/x; echo two >> a/x; cp a/x a/b/y; mv a/x a/z; printf '3\\n1\\n2\\n' | sort > a/sorted; ls -R a"), {
		stdout: "a:\nb\nsorted\nz\n\na/b:\ny\n", stderr: "", exitCode: 0,
	});
	assert.equal(await text("a/b/y"), "one\ntwo\n");
	assert.equal(await text("a/sorted"), "1\n2\n3\n");
	assert.deepEqual(await bash("mkdir empty; rmdir empty; rm -r a/b; echo 'echo script $1' > run.sh; chmod +x run.sh; ./run.sh ok; touch new; touch a; touch no/x; ls"), {
		stdout: "script ok\na\nnew\nrun.sh\n", stderr: "touch: cannot touch 'no/x': No such file or directory\n", exitCode: 0,
	});
	assert.deepEqual(await bash("tar czf t.tgz a run.sh && mkdir out && cd out && tar xzf ../t.tgz && cat a/z; exit 3"), { stdout: "one\ntwo\n", stderr: "", exitCode: 3 });
	assert.equal((await bash("if true; echo")).exitCode, 2);
	assert.equal(getOrThrow(await files.exists("a/x", context)), false);
});

test("output redirected in many pieces is complete, and visible to the next command", async () => {
	const { bash, text } = await openShell();
	assert.deepEqual(await bash("seq 1 1000000 | cat > n; wc -lc n; seq 1 3 | cat >> n; tail -n 4 n; for i in 1 2 3; do echo $i >> m; done; stat -c %s m; cat m"), {
		stdout: "1000000 6888896 n\n1000000\n1\n2\n3\n6\n1\n2\n3\n", stderr: "", exitCode: 0,
	});
	assert.equal(await text("n"), `${Array.from({ length: 1_000_000 }, (_, i) => i + 1).join("\n")}\n1\n2\n3\n`);
});

test("the shell's cat, head, tail, wc and touch answer as the GNU ones", async () => {
	const { files, bash } = await openShell();
	for (const [name, content] of [["f", "one\n\n\n\ttwo\r\nlast"], ["g", "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n"], ["wide", "中文 é\n"]] as const) {
		getOrThrow(await files.writeFile(name, content, context));
	}
	getOrThrow(await files.writeFile("bin", new Uint8Array([0, 127, 128, 200, 255, 10]), context));
	getOrThrow(await files.createDir("d", undefined, context));
	const cases: readonly [command: string, stdout: string, stderr?: string, exitCode?: number][] = [
		["cat f - bin < g | md5sum; cat f g | cat - | tail -c 3", "09778caf9c0b41f71a510ec2a4e4262c  -\n12\n"],
		["cat -n f g | head -7 | tail -n 4", "     4\t\ttwo\r\n     5\tlast1\n     6\t2\n     7\t3\n"],
		["cat -bsE f", "     1\tone$\n$\n     2\t\ttwo\r$\n     3\tlast"],
		["cat -A bin f", "^@^?M-^@M-HM-^?$\none$\n$\n$\n^Itwo^M$\nlast"],
		["cat <(echo sub) /dev/null", "sub\n"],
		["cat no f d | head -1", "one\n", "cat: no: No such file or directory\ncat: d: Is a directory\n"],
		["cat no", "", "cat: no: No such file or directory\n", 1],
		["head g | wc -l; head -n 2 g; head -3 g; head -n -10 g; head -c 3 g; head -c -24 g", "10\n1\n2\n1\n2\n3\n1\n2\n1\n21\n2"],
		["head -n1 f no g; echo $?; cat g | head -qn1 - f", "==> f <==\none\n\n==> g <==\n1\n1\n1\none\n", "head: cannot open 'no' for reading: No such file or directory\n"],
		["tail g | head -1; tail -n 2 g; tail -2 f; tail -n +11 g; tail -c 3 g; tail -c +25 g; tail -n 0 g", "3\n11\n12\n\ttwo\r\nlast11\n12\n12\n12\n"],
		["cat g | tail -n 1; tail -vn1 g; tail --lines=1 g f", "12\n==> g <==\n12\n==> g <==\n12\n\n==> f <==\nlast"],
		["wc g; wc -l g; wc -l < g; cat g | wc; wc f g; wc -mL wide", "12 12 27 g\n12 g\n12\n     12      12      27\n 4  3 16 f\n12 12 27 g\n16 15 43 total\n 5  6 wide\n"],
		["wc -l no d g", "      0 d\n     12 g\n     12 total\n", "wc: no: No such file or directory\nwc: d: Is a directory\n", 1],
		["tail -f g", "", "tail: unsupported option -f (supported: -q -v -n -c)\n", 1],
	];
	for (const [command, stdout, stderr = "", exitCode = 0] of cases) assert.deepEqual(await bash(command), { stdout, stderr, exitCode }, command);
});

test("a file too large to load is streamed, and a command that would load it says how", async () => {
	const { workspace, files, bash, execute } = await openShell();
	const lines = new TextEncoder().encode("some line of text 2\n".repeat(400_000));
	getOrThrow(await files.save("big", new Blob([...Array(9).fill(lines), "end\n"]), context));
	assert.deepEqual(await bash("cat big | awk '{n+=$5} END{print n}'; tail -n 1 big; wc -l big; cat big | head -n 1"), {
		stdout: "7200000\nend\n3600001 big\nsome line of text 2\n", stderr: "", exitCode: 0,
	});
	const refused = await bash("sort big");
	assert.match(refused.stderr, /big.*68\.7 MiB.*cat FILE/);
	assert.notEqual(refused.exitCode, 0);
	const other = new ChatFiles({ workspace, chat: 2 });
	assert.equal((await other.readTextFile("big", context)).ok, false);
	assert.equal((await other.writeFile("big", "not seen", context)).ok, false);
	const { result } = await execute("cat big big | wc -l");
	assert.match(result.ok ? "" : result.error.message, /100 MB/);
});

test("a write that is refused reaches the command", async () => {
	const { workspace, bash, text } = await openShell();
	const other = new ChatFiles({ workspace, chat: 2 });
	getOrThrow(await other.writeFile("theirs", "theirs", context));
	const refused = await bash("echo mine > theirs");
	assert.match(refused.stderr, /last changed by another chat and you have not read that version: read it first/);
	assert.equal(refused.exitCode, 1);
	assert.equal(await text("theirs"), "theirs");
	assert.equal((await bash("cat theirs > /dev/null; echo mine > theirs")).exitCode, 0);

	const small = await openShell(1024 * 1024);
	for (const command of ["seq 300000 > f; cat f", "seq 2000000 | cat > f", "seq 300000 | tee f > /dev/null"]) {
		const full = await small.bash(command);
		assert.match(full.stderr, /workspace is full/, command);
		assert.notEqual(full.exitCode, 0, command);
	}

	const original = "some line of text\n".repeat(4_000);
	for (const command of ["cat x > y && mv y x", "cat x > y; ls; mv y x", "cat x | grep text > y && cp y x", "tail -n +2 x > /tmp/y && cat /tmp/y > x"]) {
		const nearlyFull = await openShell(100_000);
		getOrThrow(await nearlyFull.files.writeFile("x", original, context));
		assert.notEqual((await nearlyFull.bash(command)).exitCode, 0, command);
		assert.equal(await nearlyFull.text("x"), original, command);
	}
});

test("a command that takes too long or is aborted ends, and long output is kept whole", async () => {
	const { files, execute, text } = await openShell();
	const spill = { afterBytes: 1000, afterLines: 10 };
	const late = await execute("seq 1 50; echo kept | cat > f; while :; do :; done", { timeout: 0.5, spill });
	assert.ok(!late.result.ok && late.result.error.code === "timeout");
	assert.equal(await text(late.result.error.spillPath!), late.stdout);
	assert.equal(await text("f"), "kept\n");

	const controller = new AbortController();
	setTimeout(() => controller.abort(), 50);
	const aborted = await execute("echo kept | cat > g; sleep 20", undefined, { ...context, abortSignal: controller.signal } as Context);
	assert.ok(!aborted.result.ok && aborted.result.error.code === "aborted");
	assert.equal(await text("g"), "kept\n");

	const long = getOrThrow((await execute("seq 1 5000", { spill })).result);
	assert.match(long.spillPath!, /^\/tmp\/bash-.*\.log$/);
	assert.match(await text(long.spillPath!), /^1\n2\n[^]*\n5000\n$/);
	assert.equal(getOrThrow((await execute("seq 1 10", { spill })).result).spillPath, undefined);
	const cut = await execute("seq 2000000", { spill });
	assert.equal(cut.stdout.length, 10 * 1024 * 1024);
	assert.match(cut.stderr, /cut at 10 MiB/);
});
