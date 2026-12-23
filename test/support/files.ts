import assert from "node:assert/strict";
import { test } from "node:test";
import "fake-indexeddb/auto";
import { createEnvConformance, type EnvConformanceProvider } from "@earendil-works/pi-durable/testing";
import { ChatFiles } from "../../src/engine/workspace/chat-files.ts";
import { Workspace, type WorkspaceOptions } from "../../src/engine/workspace/workspace.ts";
import { BACKGROUND_CONTEXT } from "../../src/lib/chord.ts";
import { ContentStore } from "../../src/lib/content-store.ts";
import { openDatabase } from "../../src/lib/idb.ts";

const missing = (name: string) => new DOMException(`No ${name}`, "NotFoundError");

/** The parts of the origin private file system `ContentStore` uses; `failWrites` stands for a full disk. */
export function fakeDirectory() {
	const files = new Map<string, File>();
	const state = { files, failWrites: false };
	const directory = {
		getDirectoryHandle: async () => directory,
		getFileHandle: async (name: string, options?: { create?: boolean }) => {
			if (!files.has(name)) {
				if (!options?.create) throw missing(name);
				files.set(name, new File([], name));
			}
			return {
				getFile: async () => files.get(name) ?? (() => { throw missing(name); })(),
				createWritable: async () => {
					const written: BlobPart[] = [];
					return {
						write: async (part: BlobPart) => {
							if (state.failWrites) throw new DOMException("No space", "QuotaExceededError");
							written.push(part);
						},
						close: async () => { files.set(name, new File(written, name)); },
						abort: async () => {},
					};
				},
			};
		},
		removeEntry: async (name: string) => { if (!files.delete(name)) throw missing(name); },
		keys: async function* () { yield* [...files.keys()]; },
	};
	return { state, files, handle: directory as unknown as FileSystemDirectoryHandle };
}

export async function openWorkspace(options: Partial<WorkspaceOptions> & { directory?: ReturnType<typeof fakeDirectory> } = {}): Promise<Workspace> {
	const { directory = fakeDirectory(), name = `workspace-${crypto.randomUUID()}`, ...rest } = options;
	return Workspace.open({ content: await ContentStore.open(`${name}-content`, directory.handle), name, ...rest });
}

export const chatView = (workspace: Workspace, chat = 1) => new ChatFiles({ workspace, chat });

export function conformance(prefix: string, withEnv: EnvConformanceProvider): void {
	for (const conformance of createEnvConformance({
		assertions: {
			ok: (value, message) => message === undefined ? assert.ok(value) : assert.ok(value, message),
			strictEqual: (actual, expected) => assert.strictEqual(actual, expected),
			deepEqual: (actual, expected) => assert.deepStrictEqual(actual, expected),
			partialDeepEqual: (actual, expected) => assert.partialDeepStrictEqual(actual, expected),
			greaterThan: (actual, expected) => assert.ok(actual > expected, `${actual} > ${expected}`),
			rejects: (operation, includes) => assert.rejects(operation, (error: Error) => error.message.includes(includes)),
		},
		withEnv,
		symlinks: false,
		listFiles: true,
	})) {
		if (/^watch|exec|git ignores|symbolic/.test(conformance.name)) continue;
		test(`${prefix}: ${conformance.name}`, () => conformance.run());
	}
}

/** Every file of the workspace and of the chat itself, by its path as the chat sees it. */
export async function filesSeenBy(workspace: Workspace, chat: number): Promise<string[]> {
	const listed = await chatView(workspace, chat).listTree("/", BACKGROUND_CONTEXT);
	return listed.ok ? listed.value.filter((entry) => entry.kind === "file").map((entry) => `/${entry.path}`) : [];
}

export type OldFile = { version: number; path: string; text: string; mtimeMs?: number };

/** Writes files the way versions until 0.4 kept them, each chat version with its own. */
export async function addOldFiles(name: string, files: readonly OldFile[]): Promise<void> {
	const db = await openDatabase(name, (db) => {
		for (const store of ["meta", "data"]) db.createObjectStore(store);
	});
	const tx = db.transaction(["meta", "data"], "readwrite");
	for (const { version, path, text, mtimeMs = 1 } of files) {
		const data = new TextEncoder().encode(text);
		tx.objectStore("meta").put({ kind: "file", size: data.length, mtimeMs }, [version, path]);
		tx.objectStore("data").put(data, [version, path]);
	}
	await new Promise((resolve) => { tx.oncomplete = resolve; });
	db.close();
}
