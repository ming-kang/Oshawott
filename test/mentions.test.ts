import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionOf, openMention, splitMentions } from "../src/panel/mentions.ts";

const mentioned = (text: string) => splitMentions(text).filter((part) => part.path).map(({ text, path, folder }) => [text, path, folder]);

test("what the panel mentions is found again in the message", () => {
	for (const [path, folder] of [["/workspace/a.txt", false], ["/workspace/数据/2026 年.csv", false], ["/workspace/docs", true], ["/workspace/My files/in", true], ["/workspace/Makefile (2)", false]] as const) {
		const mention = mentionOf(path, folder);
		assert.deepEqual(mentioned(`compare ${mention}, please`), [[mention, path, folder]]);
	}
});

test("e-mail addresses, handles and packages are not files", () => {
	const text = "ask @bob or bob@example.com about @types/node";
	assert.deepEqual(splitMentions(text), [{ text }]);
	assert.deepEqual(mentioned("see @notes.md."), [["@notes.md", "/workspace/notes.md", false]]);
	assert.equal(openMention("write to bob@exam"), undefined);
	assert.deepEqual(openMention('open @"my fi'), { start: 5, query: "my fi" });
});
