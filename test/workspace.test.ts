import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { filesExtension } from "../src/engine/files-tools.ts";
import { withAbortSignal } from "../src/lib/chord.ts";
import { chatView, conformance, fakeDirectory, openWorkspace } from "./support/files.ts";
import { until } from "./support/wait.ts";
import { context } from "./support/world.ts";

const LARGE = 100_000;
const HOUR = 60 * 60 * 1000;

conformance("workspace", async (use) => {
	const workspace = await openWorkspace();
	try {
		await use(chatView(workspace));
	} finally {
		workspace.close();
	}
});

test("parents are created, directories move with their contents, and only the chat's own places take files", async () => {
	const files = chatView(await openWorkspace());
	getOrThrow(await files.writeFile("data/raw/a.csv", "x,y\n1,2\n", context));
	getOrThrow(await files.renameFile("data", "moved", context));
	assert.equal(getOrThrow(await files.exists("data/raw/a.csv", context)), false);
	getOrThrow(await files.copyFile("moved", "copied", context));
	assert.deepEqual(getOrThrow(await files.listTree(".", context)).map(({ path, size }) => [path, size]), [
		["copied", 0], ["copied/raw", 0], ["copied/raw/a.csv", 8], ["moved", 0], ["moved/raw", 0], ["moved/raw/a.csv", 8],
	]);
	const codeOf = async (work: Promise<{ ok: boolean; error?: { code: string } }>) => (await work).error?.code;
	assert.equal(await codeOf(files.remove("/workspace", { recursive: true }, context)), "permission_denied");
	assert.equal(await codeOf(files.writeFile("/etc/passwd", "x", context)), "permission_denied");
	assert.equal(await codeOf(files.readTextFile("/etc/passwd", context)), "not_found");
	assert.equal(await codeOf(files.writeFile("moved/raw/a.csv/inner.txt", "x", context)), "not_directory");
	assert.equal(await codeOf(files.copyFile("moved", "moved/raw/again", context)), "invalid");
});

test("chats share the workspace, while attachments and temporary files stay with their chat", async () => {
	const workspace = await openWorkspace();
	const [one, two] = [chatView(workspace, 1), chatView(workspace, 2)];
	getOrThrow(await one.writeFile("notes.md", "shared", context));
	getOrThrow(await one.writeFile("/tmp/scratch", "own", context));
	getOrThrow(await one.writeFile("/attachments/a.txt", "own", context));
	assert.equal(getOrThrow(await two.readTextFile("../workspace/./notes.md", context)), "shared");
	assert.deepEqual(getOrThrow(await two.listFiles("/", undefined, context)).entries.map((entry) => entry.path), ["attachments", "tmp", "workspace", "workspace/notes.md"]);
	await workspace.clearChat(1);
	assert.deepEqual(getOrThrow(await one.listFiles("/", undefined, context)).entries.map((entry) => entry.path), ["attachments", "tmp", "workspace", "workspace/notes.md"]);
});

test("a chat overwrites what someone else wrote only after reading that very version", async () => {
	const workspace = await openWorkspace();
	const [one, two] = [chatView(workspace, 1), chatView(workspace, 2)];
	getOrThrow(await one.writeFile("report.md", "one", context));
	getOrThrow(await one.writeFile("report.md", "one again", context));
	getOrThrow(await two.writeFile("draft.md", "two", context));
	const refused = async (work: Promise<{ ok: boolean; error?: Error }>) => assert.match((await work).error?.message ?? "", /last changed by another chat/);
	await refused(two.writeFile("report.md", "two", context));
	await refused(two.renameFile("draft.md", "report.md", context));
	await refused(two.truncateFile("report.md", 1, context));
	getOrThrow(await two.appendFile("report.md", "\nadded", context));
	await refused(two.writeFile("report.md", "two", context));
	getOrThrow(await two.readTextFile("report.md", context));
	getOrThrow(await one.readTextFile("report.md", context));
	getOrThrow(await one.writeFile("report.md", "newer", context));
	await refused(two.writeFile("report.md", "two", context));
	getOrThrow(await two.readTextFile("report.md", context));
	getOrThrow(await two.writeFile("report.md", "two", context));
	assert.equal(getOrThrow(await one.readTextFile("report.md", context)), "two");
});

test("large and appended files survive a restart in few parts, whatever their size", async () => {
	const options = { name: `workspace-${crypto.randomUUID()}`, directory: fakeDirectory() };
	const before = await openWorkspace(options);
	const files = chatView(before);
	getOrThrow(await files.writeFile("log.txt", "x".repeat(LARGE), context));
	const lines = Array.from({ length: 200 }, (_, index) => `line ${index}\n`);
	for (const line of lines) getOrThrow(await files.appendFile("log.txt", line, context));
	await Promise.all(["a", "b", "c"].map(async (value) => getOrThrow(await files.appendFile("race.txt", value, context))));
	assert.ok(getOrThrow(await files.openedFile("log.txt", context)).parts.length < 12);
	before.close();

	const after = await openWorkspace(options);
	assert.equal(getOrThrow(await chatView(after).readTextFile("log.txt", context)), "x".repeat(LARGE) + lines.join(""));
	assert.deepEqual([...getOrThrow(await chatView(after).readTextFile("race.txt", context))].sort(), ["a", "b", "c"]);
	assert.equal(after.usage.value.used, LARGE + lines.join("").length + 3);
});

test("the limit holds for writes and copies, and deleted files give way to new ones, the oldest first", async () => {
	let now = 1;
	const workspace = await openWorkspace({ limit: 10, now: () => now++ });
	const files = chatView(workspace);
	const full = async (work: Promise<{ ok: boolean; error?: Error }>) => assert.match((await work).error?.message ?? "", /workspace is full/);
	getOrThrow(await files.writeFile("a", "aaaa", context));
	getOrThrow(await files.writeFile("b", "bbbb", context));
	await full(files.writeFile("c", "ccc", context));
	await full(files.copyFile("a", "c", context));
	await full(files.save("c", new Blob(["cc", "c"]).stream(), context));
	getOrThrow(await files.remove("a", undefined, context));
	getOrThrow(await files.remove("b", undefined, context));
	getOrThrow(await files.writeFile("c", "ccc", context));
	assert.deepEqual((await workspace.read((tx) => tx.below("/trash"))).filter(([, entry]) => entry.kind === "file").map(([path]) => path.split("/").at(-1)), ["b"]);
	await until(() => workspace.usage.value.used === 7 && workspace.usage.value.trash === 4);
});

test("a failed write keeps the old file and leaves no content behind", async () => {
	const directory = fakeDirectory();
	const workspace = await openWorkspace({ directory });
	const files = chatView(workspace);
	getOrThrow(await files.writeFile("kept.bin", new Uint8Array(LARGE).fill(1), context));
	directory.state.failWrites = true;
	const failed = await files.writeFile("kept.bin", new Uint8Array(LARGE).fill(2), context);
	assert.match(failed.ok ? "" : failed.error.message, /no disk space/);
	directory.state.failWrites = false;
	const controller = new AbortController();
	const endless = new ReadableStream<Uint8Array>({ pull: (stream) => { stream.enqueue(new Uint8Array(LARGE)); controller.abort(); } });
	const aborted = await files.save("kept.bin", endless, withAbortSignal(controller.signal, context));
	assert.equal(!aborted.ok && aborted.error.code, "aborted");
	assert.equal(getOrThrow(await files.readBinaryFile("kept.bin", context))[0], 1);
	assert.equal(directory.files.size, 1);
});

test("a start removes content no file refers to, unless it could still be on its way, and what was deleted a week ago", async (t) => {
	const options = { name: `workspace-${crypto.randomUUID()}`, directory: fakeDirectory() };
	const now = Date.now();
	t.mock.method(Date, "now", () => now - 8 * 24 * HOUR);
	const before = await openWorkspace(options);
	const files = chatView(before);
	getOrThrow(await files.writeFile("kept.txt", "kept", context));
	getOrThrow(await files.writeFile("gone.txt", "gone", context));
	getOrThrow(await files.remove("gone.txt", undefined, context));
	const orphan = await before.content.write(new Uint8Array(LARGE));
	t.mock.method(Date, "now", () => now);
	const arriving = await before.content.write(new Uint8Array(LARGE));
	before.close();
	const after = await openWorkspace(options);
	await until(() => !options.directory.files.has(orphan.id));
	assert.ok(options.directory.files.has(arriving.id));
	assert.deepEqual(await after.read((tx) => tx.below("/trash")), []);
	assert.equal(getOrThrow(await chatView(after).readTextFile("kept.txt", context)), "kept");
});

test("listings go depth first, bound their size and time, and observe cancellation", async () => {
	const files = chatView(await openWorkspace());
	for (const path of ["top.txt", "skip/file.txt", "a.txt", "a/z.txt", "a/deep/end.txt", ".git/config"]) getOrThrow(await files.writeFile(path, "x", context));
	const pathsOf = async (options: Parameters<typeof files.listFiles>[1], path = ".") => {
		const { entries, truncated } = getOrThrow(await files.listFiles(path, options, context));
		return [...entries.map((entry) => entry.path), ...(truncated ? ["…"] : [])];
	};
	assert.deepEqual(await pathsOf({ hidden: false, exclude: ["skip"] }), ["a", "a/deep", "a/deep/end.txt", "a/z.txt", "a.txt", "top.txt"]);
	assert.deepEqual(await pathsOf({ maxEntries: 2 }, "a"), ["deep", "deep/end.txt", "…"]);
	assert.deepEqual(await pathsOf({ maxBytes: 5 }, "a"), ["…"]);
	assert.deepEqual(await pathsOf({ timeoutMs: 0 }), ["…"]);
	const controller = new AbortController();
	const listing = files.listFiles(".", undefined, withAbortSignal(controller.signal, context));
	controller.abort();
	const stopped = await listing;
	assert.equal(!stopped.ok && stopped.error.code, "aborted");
});

test("ls falls back to the top level of a directory that holds more than it lists", async () => {
	const workspace = await openWorkspace();
	await workspace.write(async (tx) => {
		await tx.put("/workspace/many", { kind: "directory", mtimeMs: 0 });
		for (let i = 0; i < 1000; i++) await tx.put(`/workspace/many/${i}`, { kind: "file", size: 0, mtimeMs: 0, writer: null, parts: [] });
	});
	const tool = filesExtension({ fetch }).tools!.find((tool) => tool.name === "ls")!;
	const list = async (path: string) => tool.execute({ path }, { env: chatView(workspace) } as unknown as ToolExecutionApi, context);
	assert.equal(((await list("many")).structuredOutput as unknown[]).length, 1000);
	const top = await list(".");
	assert.deepEqual(top.structuredOutput, [{ path: "many", kind: "directory", size: 0 }]);
	assert.match(JSON.stringify(top.output), /1 of the 1001 entries/);
	await assert.rejects(tool.execute({}, {} as ToolExecutionApi, context), /no files/);
});

test("joinPath preserves relative parent traversal and normalizes absolute paths", async () => {
	const files = chatView(await openWorkspace());
	for (const [parts, expected] of [
		[["..", "a.txt"], "../a.txt"], [["a", "..", "..", "b"], "../b"],
		[["/workspace", "..", "tmp"], "/tmp"], [["/", "..", ".."], "/"], [[], "."],
	] as const) assert.equal(getOrThrow(await files.joinPath([...parts], context)), expected);
});
