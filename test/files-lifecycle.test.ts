import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { type ExecutionEnv, getOrThrow } from "@earendil-works/pi-durable/env";
import { obj } from "@earendil-works/pi-schema";
import { FileDeletesDoc } from "../src/engine/docs.ts";
import type { Engine } from "../src/engine/engine.ts";
import type { Workspace } from "../src/engine/workspace/workspace.ts";
import { chatView, fakeDirectory, filesSeenBy, openWorkspace } from "./support/files.ts";
import { until } from "./support/wait.ts";
import { connectPanel, context, openEngine, type Panel, persistentStorage, serveBrowser, useModel } from "./support/world.ts";

type World = { engine(): Engine; workspace(): Workspace; panel(): Promise<Panel>; restart(): Promise<void>; faux: ReturnType<typeof fauxProvider> };

async function withWorld(use: (world: World) => Promise<void>, extensions: readonly Extension[] = []) {
	const storage = persistentStorage();
	const faux = fauxProvider({ models: [{ id: "faux-1" }] });
	const credentials = new InMemoryCredentialStore();
	const models = createModels({ credentials });
	models.setProvider(faux.provider);
	const broker = await serveBrowser();
	const panels = new Set<Panel>();
	const stored = { name: `workspace-${crypto.randomUUID()}`, directory: fakeDirectory() };
	let workspace: Workspace;
	const open = async () => {
		workspace = await openWorkspace(stored);
		return openEngine(broker, { storage, models, credentials, workspace, extensions });
	};
	let engine = await open();
	const close = async () => {
		for (const panel of panels) await panel.close();
		panels.clear();
		await engine.close();
	};
	try {
		await use({
			engine: () => engine, workspace: () => workspace, faux,
			restart: async () => { await close(); engine = await open(); },
			panel: async () => {
				const panel = await connectPanel(engine);
				panels.add(panel);
				await useModel(panel.settings, faux);
				return panel;
			},
		});
	} finally {
		await close();
		await broker.close(context);
	}
}

for (const when of ["before", "after"] as const) {
	test(`file deletion resumes after a failure ${when} clearing, leaving other chats and the workspace intact`, async (t) => {
		await withWorld(async (world) => {
			const panel = await world.panel();
			const id = await panel.chats.createChat({}, context);
			const other = await panel.chats.createChat({}, context);
			for (const chat of [id, other]) getOrThrow(await chatView(world.workspace(), chat).writeFile("/attachments/notes.txt", "own", context));
			getOrThrow(await chatView(world.workspace(), id).writeFile("shared.txt", "kept", context));
			const workspace = world.workspace();
			const { clearChat } = workspace;
			t.mock.method(workspace, "clearChat", async (chat: number) => {
				if (when === "after") await clearChat.call(workspace, chat);
				throw new Error("simulated interruption");
			});
			await assert.rejects(panel.chats.deleteChat({ id }, context), /simulated interruption/);
			await until(() => panel.chats.chats.value.every((chat) => chat.id !== id), "the chat leaving the list");
			assert.deepEqual((await world.engine().harness.snapshot(FileDeletesDoc, context))!.pending.map((intent) => intent.conversation), [id]);
			await world.restart();
			assert.deepEqual((await world.engine().harness.snapshot(FileDeletesDoc, context))!.pending, []);
			assert.deepEqual(await filesSeenBy(world.workspace(), id), ["/workspace/shared.txt"]);
			assert.deepEqual(await filesSeenBy(world.workspace(), other), ["/attachments/notes.txt", "/workspace/shared.txt"]);
		});
	});
}

test("deleted chats cannot submit or read files through old/new references or write through an old environment", async () => {
	let captured: ExecutionEnv | undefined;
	const capture = defineExtension({ name: "capture", tools: [defineTool({
		name: "capture_env", description: "test", parameters: obj({}),
		execute: async (_args, api) => { captured = api.env; return { output: [{ type: "text", text: "captured" }] }; },
	})] });
	await withWorld(async (world) => {
		world.faux.setResponses([fauxAssistantMessage(fauxToolCall("capture_env", {}), { stopReason: "toolUse" }), fauxAssistantMessage("Done.")]);
		const panel = await world.panel();
		const id = await panel.chats.createChat({}, context);
		const held = await panel.chat(id);
		await held.send({ text: "Capture.", requestId: "capture" }, context);
		const deadline = Date.now() + 5000;
		while (!captured) {
			if (Date.now() > deadline) throw new Error("no environment");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		await panel.chats.deleteChat({ id }, context);
		await assert.rejects(held.send({ text: "Recreate files.", requestId: "old" }, context), /No chat/);
		await assert.rejects(held.openFile({ path: "notes.txt" }, context), /No chat/);
		const next = await (await world.panel()).chat(id);
		await assert.rejects(next.send({ text: "Recreate files.", requestId: "new" }, context), /No chat/);
		const refused = await captured.writeFile("ghost.txt", "ghost", context);
		assert.equal(!refused.ok && refused.error.code, "permission_denied");
		assert.deepEqual(await filesSeenBy(world.workspace(), id), []);
	}, [capture]);
});

test("deleting a running tool cancels it and rejects a late write through its captured environment", async () => {
	const started = Promise.withResolvers<void>();
	const attempted = Promise.withResolvers<{ ok: boolean; code?: string }>();
	const extension = defineExtension({ name: "wait", tools: [defineTool({
		name: "wait_for_abort", description: "test", parameters: obj({}), replay: "unsafe",
		execute: async (_args, api, ctx) => {
			const env = api.env!;
			started.resolve();
			await new Promise<void>((resolve) => {
				if (ctx.abortSignal?.aborted) resolve();
				else ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
			});
			const result = await env.writeFile("late.txt", "late", context);
			attempted.resolve({ ok: result.ok, ...(!result.ok ? { code: result.error.code } : {}) });
			return { output: [{ type: "text", text: "ended" }] };
		},
	})] });
	await withWorld(async (world) => {
		world.faux.setResponses([fauxAssistantMessage(fauxToolCall("wait_for_abort", {}), { stopReason: "toolUse" })]);
		const panel = await world.panel();
		const id = await panel.chats.createChat({}, context);
		await (await panel.chat(id)).send({ text: "Wait.", requestId: "wait" }, context);
		await started.promise;
		await panel.chats.deleteChat({ id }, context);
		assert.deepEqual(await attempted.promise, { ok: false, code: "permission_denied" });
		assert.deepEqual(await filesSeenBy(world.workspace(), id), []);
	}, [extension]);
});

test("chat deletion waits for an attachment write in flight on any of its versions before clearing the files", async (t) => {
	const writing = Promise.withResolvers<void>();
	const proceed = Promise.withResolvers<void>();
	await withWorld(async (world) => {
		world.faux.setResponses([fauxAssistantMessage("Original."), fauxAssistantMessage("Edited.")]);
		const panel = await world.panel();
		const id = await panel.chats.createChat({}, context);
		const original = await panel.chat(id);
		await original.send({ text: "First.", requestId: "first" }, context);
		const entry = await until(() => original.view.value?.entries.find((item) => item.kind === "pi.user")?.id, "the first input");
		const version = await panel.chats.forkChat({ version: id, entry, text: "Edited.", requestId: "fork" }, context);
		const held = await panel.chat(version);
		const workspace = world.workspace();
		const { write } = workspace.content;
		t.mock.method(workspace.content, "write", async (source: Uint8Array) => {
			writing.resolve();
			await proceed.promise;
			return write.call(workspace.content, source);
		});
		const clearing = t.mock.method(workspace, "clearChat");
		const sending = held.send({ text: "Race.", requestId: "pending-write", attachments: [
			{ id: "notes", name: "notes.txt", mimeType: "text/plain", data: new TextEncoder().encode("notes") },
		] }, context);
		await writing.promise;
		const removing = panel.chats.deleteChat({ id }, context);
		try {
			await Promise.race([removing, new Promise((resolve) => setTimeout(resolve, 100))]);
			assert.equal(clearing.mock.callCount(), 0, "the deletion cannot clear files ahead of the admitted write");
		} finally {
			proceed.resolve();
			await Promise.allSettled([sending, removing]);
		}
		await sending;
		await removing;
		assert.deepEqual(await filesSeenBy(workspace, id), []);
	});
});

test("another panel cannot admit input while file deletion is pending", async (t) => {
	const started = Promise.withResolvers<void>();
	const proceed = Promise.withResolvers<void>();
	await withWorld(async (world) => {
		const first = await world.panel();
		const id = await first.chats.createChat({}, context);
		const second = await world.panel();
		const held = await second.chat(id);
		const workspace = world.workspace();
		const { clearChat } = workspace;
		t.mock.method(workspace, "clearChat", async (chat: number) => {
			started.resolve();
			await proceed.promise;
			await clearChat.call(workspace, chat);
		});
		const deleting = first.chats.deleteChat({ id }, context);
		try {
			await started.promise;
			assert.deepEqual((await world.engine().harness.snapshot(FileDeletesDoc, context))!.pending.map((intent) => intent.conversation), [id]);
			await assert.rejects(held.openFile({ path: "notes.txt" }, context), /No chat/);
			const sending = held.send({ text: "Race.", requestId: "race" }, context);
			const rejected = assert.rejects(sending, /No chat/);
			proceed.resolve();
			await rejected;
		} finally {
			proceed.resolve();
			await deleting;
		}
		assert.deepEqual(await filesSeenBy(workspace, id), []);
	});
});
