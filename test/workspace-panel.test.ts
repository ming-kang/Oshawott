import assert from "node:assert/strict";
import { test } from "node:test";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { chatView, openWorkspace } from "./support/files.ts";
import { until } from "./support/wait.ts";
import { connectPanel, context, openEngine, serveBrowser, type WorkspaceRef } from "./support/world.ts";

async function withWorkspace(use: (panel: WorkspaceRef, workspace: Awaited<ReturnType<typeof openWorkspace>>, upload: (path: string, text: string, replace?: boolean) => Promise<string>) => Promise<void>, limit?: number) {
	const broker = await serveBrowser();
	const workspace = await openWorkspace({ limit });
	const engine = await openEngine(broker, { workspace });
	const panel = await connectPanel(engine);
	try {
		await use(panel.workspace, workspace, async (path, text, replace = false) =>
			panel.workspace.add({ path, parts: [await workspace.content.write(new Blob([text]))], replace }, context));
	} finally {
		await panel.close();
		await engine.close();
		await broker.close(context);
	}
}

const pathsIn = async (panel: WorkspaceRef, path: string) => (await panel.list({ path }, context))?.map((entry) => entry.path.slice("/workspace/".length));

test("uploads never overwrite: a taken name gets a number, and a replaced file can be restored", () => withWorkspace(async (panel, workspace, upload) => {
	assert.equal(await upload("/workspace/data/in/a.tar.gz", "one"), "/workspace/data/in/a.tar.gz");
	assert.deepEqual(await panel.taken({ paths: ["/workspace/data/in/a.tar.gz", "/workspace/b"] }, context), ["/workspace/data/in/a.tar.gz"]);
	assert.equal(await upload("/workspace/data/in/a.tar.gz", "two"), "/workspace/data/in/a.tar (2).gz");
	assert.equal(await upload("/workspace/data/in/a.tar.gz", "three", true), "/workspace/data/in/a.tar.gz");
	const [replaced] = await panel.trash(context);
	assert.deepEqual([replaced?.from, replaced?.kind, replaced?.size], ["/workspace/data/in/a.tar.gz", "file", 3]);
	await panel.restore({ ids: [replaced!.id] }, context);
	const opened = await panel.open({ path: "/workspace/data/in/a.tar (3).gz" }, context);
	assert.equal(await (await workspace.content.blobOf(opened!.parts)).text(), "one");
	assert.deepEqual(await panel.trash(context), []);
	for (const path of ["/workspace", "/workspace/../x", "/tmp/x", "/workspace/a/../b", "/workspace/a:b", "relative"]) {
		await assert.rejects(upload(path, "x"), path);
	}
}));

test("folders move, copy, get another name and come back from the trash with what is in them", () => withWorkspace(async (panel, _workspace, upload) => {
	await upload("/workspace/docs/old/a.txt", "a");
	await upload("/workspace/b.txt", "b");
	await panel.createFolder({ path: "/workspace/target" }, context);
	assert.deepEqual(await panel.copy({ paths: ["/workspace/docs", "/workspace/docs/old"], to: "/workspace" }, context), ["/workspace/docs (2)"]);
	assert.deepEqual(await panel.move({ paths: ["/workspace/docs", "/workspace/b.txt"], to: "/workspace/target" }, context), ["/workspace/target/docs", "/workspace/target/b.txt"]);
	await assert.rejects(panel.move({ paths: ["/workspace/target"], to: "/workspace/target/docs" }, context), /into itself/);
	await assert.rejects(panel.rename({ path: "/workspace/target", name: "docs (2)" }, context), /already a file/);
	await panel.rename({ path: "/workspace/target", name: "kept" }, context);
	assert.deepEqual(await pathsIn(panel, "/workspace"), ["docs (2)", "kept"]);
	const ids = await panel.remove({ paths: ["/workspace/kept/docs/old", "/workspace/kept"] }, context);
	assert.equal(ids.length, 1);
	assert.equal(await panel.list({ path: "/workspace/kept" }, context), null);
	await until(() => panel.usage.value.trash === 2 && panel.usage.value.used === 3);
	assert.deepEqual(await panel.restore({ ids }, context), ["/workspace/kept"]);
	assert.deepEqual(await pathsIn(panel, "/workspace/kept/docs/old"), ["kept/docs/old/a.txt"]);
	await panel.remove({ paths: ["/workspace/kept"] }, context);
	await panel.purge({}, context);
	assert.deepEqual(await panel.trash(context), []);
	await until(() => panel.usage.value.used === 1);
}));

test("what was deleted comes back next to a file that took its folder's name", () => withWorkspace(async (panel, _workspace, upload) => {
	await upload("/workspace/docs/a/x.txt", "x");
	const ids = [...await panel.remove({ paths: ["/workspace/docs/a/x.txt"] }, context), ...await panel.remove({ paths: ["/workspace/docs/a"] }, context)];
	await upload("/workspace/docs/a", "a file");
	assert.deepEqual((await panel.restore({ ids }, context)).sort(), ["/workspace/docs/a (2)", "/workspace/docs/x.txt"]);
}));

test("the user can rename and delete what a chat named in ways the user cannot", () => withWorkspace(async (panel, workspace) => {
	const long = "x".repeat(255);
	for (const name of ["notes: today.md", "a\\b", long]) getOrThrow(await chatView(workspace).writeFile(name, "1", context));
	assert.equal(await panel.rename({ path: "/workspace/notes: today.md", name: "notes.md" }, context), "/workspace/notes.md");
	await assert.rejects(panel.rename({ path: "/workspace/notes.md", name: "a:b" }, context));
	const [copy] = await panel.copy({ paths: [`/workspace/${long}`], to: "/workspace" }, context);
	assert.equal(copy, `/workspace/${"x".repeat(251)} (2)`);
	await panel.remove({ paths: ["/workspace/a\\b", "/workspace/notes.md", `/workspace/${long}`, copy!] }, context);
	assert.deepEqual(await pathsIn(panel, "/workspace"), []);
}));

test("search ranks names before folders, and lists the latest files without a query", () => withWorkspace(async (panel, _workspace, upload) => {
	for (const path of ["sales/2024.csv", "notes/sales.md", "other/my sales.txt", "s/a/l/e/s.txt"]) await upload(`/workspace/${path}`, "x");
	const search = async (query: string, limit = 10) => (await panel.search({ query, limit }, context)).map((entry) => entry.path.slice("/workspace/".length));
	assert.deepEqual(await search("sales"), ["sales", "notes/sales.md", "other/my sales.txt", "sales/2024.csv", "s/a/l/e/s.txt"]);
	assert.deepEqual(await search("nothing like it"), []);
	assert.equal((await search("")).length, 4);
}));

test("a full workspace refuses uploads with a problem the panel can show", () => withWorkspace(async (panel, workspace, upload) => {
	getOrThrow(await chatView(workspace).writeFile("taken", "1234", context));
	await assert.rejects(upload("/workspace/big", "123456"), (error: { details?: { problem?: string } }) => error.details?.problem === "problem.quota");
	assert.deepEqual(await pathsIn(panel, "/workspace"), ["taken"]);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal((await workspace.content.ids()).length, 1, "refused contents are removed");
	await panel.remove({ paths: ["/workspace/taken"] }, context);
	await Promise.all(["a", "b", "c", "d"].map((name) => upload(`/workspace/${name}`, "12")));
	assert.deepEqual([await pathsIn(panel, "/workspace"), await panel.trash(context)], [["a", "b", "c", "d"], []]);
}, 8));
