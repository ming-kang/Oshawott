import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatFork, ChatSummary } from "../src/contracts/chat.ts";
import { versionSwitches } from "../src/panel/versions.ts";

const chat = (id: number, updatedAt: number, fork: ChatFork | null = null): ChatSummary => ({
	id, title: "Tides", createdAt: id, updatedAt, status: "idle", group: 1, shown: false, fork,
});
// Chat 1 asks at entries 1 and 4. Chat 2 edits entry 4 (resending it as entry 10, then asking again at 12); chat 3
// edits that resent input; chat 4 edits chat 2's later question (resending it as entry 30).
const original = chat(1, 1);
const edited = chat(2, 2, { parent: 1, at: 3, slot: { chat: 1, entry: 4 } });
const editedAgain = chat(3, 3, { parent: 2, at: 3, slot: { chat: 1, entry: 4 } });
const later = chat(4, 9, { parent: 2, at: 11, slot: { chat: 2, entry: 12 } });
const chats = [original, edited, editedAgain, later];
const shown = (current: number, users: number[], from?: number) =>
	Object.fromEntries([...versionSwitches(chats, current, users, from)].map(([entry, { index, chats }]) => [entry, [index, ...chats]]));

test("each version of a message opens the chat that most recently continued it", () => {
	// The original's second question has three versions; chat 2's opens as chat 4, which continued it more recently.
	assert.deepEqual(shown(1, [1, 4]), { 4: [0, 1, 4, 3] });
	// An edit of a resent input is a version of the original message, not of the resent copy.
	assert.deepEqual(shown(3, [1, 20]), { 20: [2, 1, 4, 3] });
	// A later edit keeps its parent's version of the earlier message, which the parent's resent input stands for.
	assert.deepEqual(shown(4, [1, 10, 30]), { 10: [1, 1, 4, 3], 30: [1, 2, 4] });
});

test("a resent input is not recognised before its fork point is loaded", () => {
	assert.deepEqual(shown(3, [20], 15), {});
	assert.deepEqual(shown(1, [1, 4]), shown(1, [1, 4], 1));
});
