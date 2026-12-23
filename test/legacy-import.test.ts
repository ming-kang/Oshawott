import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRecord } from "../src/engine/docs.ts";
import { ChatFiles } from "../src/engine/workspace/chat-files.ts";
import { importLegacyFiles } from "../src/engine/workspace/legacy-import.ts";
import { addOldFiles, chatView, fakeDirectory, filesSeenBy, openWorkspace } from "./support/files.ts";
import { context } from "./support/world.ts";

const chat = (id: number, name: string, versions = [id], current = id): ChatRecord => ({
	id, current, firstInput: null, name: { by: "user", text: name },
	versions: versions.map((id) => ({ id, createdAt: 0, updatedAt: 0, fork: null })),
});
const unexpected = (error: unknown) => { throw error; };
const stillThere = async (name: string) => (await indexedDB.databases()).some((database) => database.name === name);

test("each chat's old files move to a folder of its own, and paths in its messages still lead to them", async () => {
	const name = `old-${crypto.randomUUID()}`;
	const workspace = await openWorkspace();
	await addOldFiles(name, [
		{ version: 1, path: "/workspace/data/report.md", text: "first" },
		{ version: 1, path: "/workspace/same.txt", text: "same" },
		{ version: 1, path: "/tmp/scratch", text: "dropped" },
		{ version: 2, path: "/workspace/data/report.md", text: "edited", mtimeMs: 2 },
		{ version: 2, path: "/workspace/same.txt", text: "same" },
		{ version: 2, path: "/workspace/attachments/r-1-a.txt", text: "attached" },
		{ version: 3, path: "/workspace/same.txt", text: "other chat" },
		{ version: 9, path: "/workspace/deleted.txt", text: "of a deleted chat" },
	]);
	await importLegacyFiles(workspace, [chat(1, "Q1/Q2: sales", [1, 2], 2), chat(3, "Q1/Q2: sales")], name, unexpected);
	assert.deepEqual(await filesSeenBy(workspace, 1), [
		"/attachments/r-1-a.txt",
		"/workspace/Imported/Q1 Q2 sales/data/report.md", "/workspace/Imported/Q1 Q2 sales/same.txt",
		"/workspace/Imported/Q1 Q2 sales (2)/same.txt",
		"/workspace/Imported/Q1 Q2 sales (version 1)/data/report.md",
	]);
	const first = new ChatFiles({ workspace, chat: 1, version: 1 });
	assert.equal(await first.moved("/workspace/data/report.md"), "/workspace/Imported/Q1 Q2 sales (version 1)/data/report.md");
	assert.equal(await first.moved("/workspace/same.txt"), "/workspace/Imported/Q1 Q2 sales/same.txt");
	assert.equal(await first.moved("/workspace/attachments/r-1-a.txt"), "/attachments/r-1-a.txt");
	const read = await first.readTextFile("data/report.md", context);
	assert.match(read.ok ? "" : read.error.message, /now at \/workspace\/Imported\/Q1 Q2 sales \(version 1\)\/data\/report\.md/);
	assert.equal(await stillThere(name), false);
});

test("files an import could not store stay behind and follow at the next start, into the same folder", async () => {
	const name = `old-${crypto.randomUUID()}`;
	const directory = fakeDirectory();
	const workspace = await openWorkspace({ directory });
	await addOldFiles(name, [{ version: 1, path: "/workspace/big.txt", text: "x".repeat(100_000) }, { version: 1, path: "/workspace/small.txt", text: "x" }]);
	directory.state.failWrites = true;
	const errors: unknown[] = [];
	await importLegacyFiles(workspace, [chat(1, "Old name")], name, (error) => errors.push(error));
	assert.equal(errors.length, 1);
	assert.deepEqual(await filesSeenBy(workspace, 1), ["/workspace/Imported/Old name/small.txt"]);
	directory.state.failWrites = false;
	await importLegacyFiles(workspace, [chat(1, "New name")], name, unexpected);
	assert.deepEqual(await filesSeenBy(workspace, 1), ["/workspace/Imported/Old name/big.txt", "/workspace/Imported/Old name/small.txt"]);
	assert.equal((await chatView(workspace, 1).readTextFile("Imported/Old name/big.txt", context) as { value: string }).value.length, 100_000);
	assert.equal(await stillThere(name), false);
});
