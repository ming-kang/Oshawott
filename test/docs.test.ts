import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createRegistry, defineDoc, Harness, type JsonObject } from "@earendil-works/pi-durable";
import { TargetDoc, WorkspaceDoc } from "../src/engine/docs.ts";
import { context, openEngine, persistentStorage, serveBrowser } from "./support/world.ts";

test("older workspace and target documents migrate on first open, losing no state", async () => {
	const storage = persistentStorage();
	const WorkspaceV1 = defineDoc<JsonObject>({ kind: "oshawott.workspace", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });
	const TargetV1 = defineDoc<JsonObject>({
		kind: "oshawott.target", version: 1, scope: "conversation", history: "latest", fork: "current", initial: () => ({}), checkpointWhen: () => true,
	});
	const credentials = new InMemoryCredentialStore();
	const old = await Harness.open(storage, { models: createModels({ credentials }), registry: createRegistry() }, context);
	const [first, second] = [await old.createConversation({ ownership: { kind: "ownerless" } }, context), await old.createConversation({ ownership: { kind: "ownerless" } }, context)];
	await old.commit(async (tx) => {
		Object.assign(await tx.doc(WorkspaceV1), {
			chats: [{ id: first.id, title: "Old chat", createdAt: 5 }, { id: second.id, title: "", createdAt: 7, updatedAt: 9, titleSource: "auto" }],
			defaultModel: null, autoTitle: true, autoRetry: false,
		});
		Object.assign(await tx.doc(TargetV1, first.id), { tabId: 3, opened: [{ tabId: 3, session: "s" }] });
	}, context);
	await old.close(context);

	const broker = await serveBrowser();
	const engine = await openEngine(broker, { storage, credentials });
	try {
		const workspace = await engine.harness.snapshot(WorkspaceDoc, context);
		assert.deepEqual(workspace?.chats, [
			{ id: first.id, title: "Old chat", createdAt: 5, updatedAt: 5, titleSource: "manual" },
			{ id: second.id, title: "", createdAt: 7, updatedAt: 9, titleSource: "auto" },
		]);
		assert.deepEqual(workspace?.preferences, { autoTitle: true, autoCompaction: true, autoRetry: false, confirmActions: false, nativeInput: true });
		assert.equal(workspace?.defaultThinkingLevel, "off");
		assert.equal(workspace?.busyMode, "steer");
		assert.deepEqual(await engine.harness.snapshot(TargetDoc, first.id, context), { tabId: 3, opened: [{ tabId: 3, session: "s" }] });
	} finally {
		await engine.close();
	}

	// A version 2 workspace has its switches, but not those added since: they take their defaults.
	const storageV2 = persistentStorage();
	const WorkspaceV2 = defineDoc<JsonObject>({ kind: "oshawott.workspace", version: 2, scope: "session", initial: () => ({}), checkpointWhen: () => true });
	const older = await Harness.open(storageV2, { models: createModels({ credentials }), registry: createRegistry() }, context);
	await older.commit(async (tx) => {
		Object.assign(await tx.doc(WorkspaceV2), {
			chats: [], defaultModel: null, defaultThinkingLevel: "high", busyMode: "followUp",
			preferences: { autoTitle: true, autoCompaction: false, autoRetry: true, confirmActions: true },
		});
	}, context);
	await older.close(context);
	const upgraded = await openEngine(broker, { storage: storageV2, credentials });
	try {
		const workspace = await upgraded.harness.snapshot(WorkspaceDoc, context);
		assert.deepEqual(workspace?.preferences, { autoTitle: true, autoCompaction: false, autoRetry: true, confirmActions: true, nativeInput: true });
		assert.equal(workspace?.defaultThinkingLevel, "high");
		assert.equal(workspace?.busyMode, "followUp");
	} finally {
		await upgraded.close();
	}
});
