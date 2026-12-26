import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createRegistry, defineDoc, Harness, type JsonObject } from "@earendil-works/pi-durable";
import type { EngineOptions } from "../src/engine/engine.ts";
import { ChatsDoc, FileDeletesDoc, SettingsDoc, TargetDoc } from "../src/engine/docs.ts";
import { addOldFiles, filesSeenBy, openWorkspace } from "./support/files.ts";
import { context, openEngine, persistentStorage, serveBrowser } from "./support/world.ts";

const oldDoc = (kind: string, version: number) =>
	defineDoc<JsonObject>({ kind, version, scope: "session", initial: () => ({}), checkpointWhen: () => true });
const preferences = { autoCompaction: false, autoRetry: true, confirmActions: true };

async function upgrade(write: (old: Harness) => Promise<void>, options: Partial<EngineOptions> = {}) {
	const storage = persistentStorage();
	const credentials = new InMemoryCredentialStore();
	const old = await Harness.open(storage, { models: createModels({ credentials }), registry: createRegistry() }, context);
	await write(old);
	await old.close(context);
	return openEngine(await serveBrowser(), { storage, credentials, ...options });
}

test("documents of the first releases migrate on first open, losing no state", async () => {
	let ids: number[] = [];
	const engine = await upgrade(async (old) => {
		const conversations = [await old.createConversation({ ownership: { kind: "ownerless" } }, context), await old.createConversation({ ownership: { kind: "ownerless" } }, context)];
		ids = conversations.map((conversation) => conversation.id);
		await old.commit(async (tx) => {
			Object.assign(await tx.doc(oldDoc("oshawott.workspace", 1)), {
				chats: [
					{ id: ids[0]!, title: "Old chat", createdAt: 5 },
					{ id: ids[1]!, title: "First words", createdAt: 7, updatedAt: 9, titleSource: "fallback", fallbackTitle: "First words", titleInitialized: true },
				],
				defaultModel: null, autoTitle: true, autoRetry: false,
			});
			const TargetV1 = defineDoc<JsonObject>({
				kind: "oshawott.target", version: 1, scope: "conversation", history: "latest", fork: "current", initial: () => ({}), checkpointWhen: () => true,
			});
			Object.assign(await tx.doc(TargetV1, conversations[0]!.id), { tabId: 3, opened: [{ tabId: 3, session: "s" }] });
		}, context);
	});
	try {
		const [first, second] = ids as [number, number];
		assert.deepEqual((await engine.harness.snapshot(ChatsDoc, context))?.chats, [
			{ id: first, firstInput: null, name: { by: "user", text: "Old chat" }, current: first, versions: [{ id: first, createdAt: 5, updatedAt: 5, fork: null }] },
			{ id: second, firstInput: "First words", name: null, current: second, versions: [{ id: second, createdAt: 7, updatedAt: 9, fork: null }] },
		]);
		assert.deepEqual(await engine.harness.snapshot(SettingsDoc, context), {
			defaultModel: null, defaultThinkingLevel: "off", busyMode: "steer", instructions: null,
			preferences: { autoCompaction: true, autoRetry: false, confirmActions: false, nativeInput: true, pageCode: false, notifications: false },
		});
		assert.deepEqual(await engine.harness.snapshot(TargetDoc, first as never, context), { tabId: 3, opened: [{ tabId: 3, session: "s" }] });
	} finally {
		await engine.close();
	}
});

test("settings of 0.5 drop the switch for automatic titles and keep the rest", async () => {
	const kept = { defaultModel: null, defaultThinkingLevel: "high", busyMode: "followUp", instructions: "Mine" };
	const engine = await upgrade(async (old) => {
		await old.commit(async (tx) => {
			Object.assign(await tx.doc(oldDoc("oshawott.settings", 2)), { ...kept, preferences: { autoTitle: false, ...preferences, nativeInput: false, pageCode: true } });
		}, context);
	});
	try {
		assert.deepEqual(await engine.harness.snapshot(SettingsDoc, context), { ...kept, preferences: { ...preferences, nativeInput: false, pageCode: true, notifications: false } });
	} finally {
		await engine.close();
	}
});

test("version groups, settings and pending file deletions of 0.3 migrate once", async () => {
	const workspace = await openWorkspace();
	const legacyFiles = `oshawott-files-${crypto.randomUUID()}`;
	const slot = { chat: 0, entry: 4 };
	let ids: number[] = [];
	const engine = await upgrade(async (old) => {
		for (let index = 0; index < 5; index++) ids.push((await old.createConversation({ ownership: { kind: "ownerless" } }, context)).id);
		const [root, fork, unshown, unshownFork, deleted] = ids as [number, number, number, number, number];
		slot.chat = root;
		await addOldFiles(legacyFiles, [root, deleted].map((version) => ({ version, path: "/workspace/attachments/old.txt", text: "old" })));
		await old.commit(async (tx) => {
			Object.assign(await tx.doc(oldDoc("oshawott.workspace", 3)), {
				chats: [
					{ id: root, title: "Tides", createdAt: 1, updatedAt: 9, titleSource: "auto", fallbackTitle: "When is high tide", titleInitialized: true, shown: fork },
					{ id: unshown, title: "", createdAt: 2, updatedAt: 2, titleSource: "fallback" },
					{ id: fork, title: "Copied", createdAt: 3, updatedAt: 3, titleSource: "manual", titleInitialized: true, group: root, forkRequestId: "r", fork: { parent: root, at: 3, slot } },
					{ id: unshownFork, title: "", createdAt: 4, updatedAt: 4, titleSource: "manual", group: unshown, forkRequestId: "s", fork: { parent: unshown, at: null, slot: { chat: unshown, entry: 1 } } },
				],
				defaultModel: null, defaultThinkingLevel: "high", busyMode: "followUp", preferences: { autoTitle: true, ...preferences }, instructions: "Mine",
			});
			Object.assign(await tx.doc(oldDoc("oshawott.attachment-deletes", 1)), {
				pending: [{ id: `chat:${deleted}`, chat: deleted }, { id: "a", chat: root, paths: ["/workspace/attachments/old.txt"] }],
			});
		}, context);
	}, { workspace, legacyFiles });
	try {
		const [root, fork, unshown, unshownFork, deleted] = ids as [number, number, number, number, number];
		assert.deepEqual((await engine.harness.snapshot(ChatsDoc, context))?.chats, [
			{ id: root, firstInput: "When is high tide", name: { by: "model", text: "Tides" }, current: fork, versions: [
				{ id: root, createdAt: 1, updatedAt: 9, fork: null },
				{ id: fork, createdAt: 3, updatedAt: 3, fork: { parent: root, at: 3, slot: { version: root, entry: 4 }, requestId: "r" } },
			] },
			{ id: unshown, firstInput: null, name: null, current: unshownFork, versions: [
				{ id: unshown, createdAt: 2, updatedAt: 2, fork: null },
				{ id: unshownFork, createdAt: 4, updatedAt: 4, fork: { parent: unshown, at: null, slot: { version: unshown, entry: 1 }, requestId: "s" } },
			] },
		]);
		assert.deepEqual(await engine.harness.snapshot(SettingsDoc, context), {
			defaultModel: null, defaultThinkingLevel: "high", busyMode: "followUp", instructions: "Mine", preferences: { ...preferences, nativeInput: true, pageCode: false, notifications: false },
		});
		assert.deepEqual((await engine.harness.snapshot(FileDeletesDoc, context))?.pending, []);
		for (const id of [root, deleted]) assert.deepEqual(await filesSeenBy(workspace, id), []);
		for (const kind of ["oshawott.workspace", "oshawott.attachment-deletes"]) {
			assert.equal(await engine.harness.snapshot(oldDoc(kind, 3), context), undefined, `${kind} is retired`);
		}
	} finally {
		await engine.close();
	}
});
