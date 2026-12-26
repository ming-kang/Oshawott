import assert from "node:assert/strict";
import { test } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { BrowserToolsOptions } from "../src/engine/browser-tools/call.ts";
import { browserExtension } from "../src/engine/browser-tools/extension.ts";
import { filesExtension } from "../src/engine/files-tools.ts";

const tools = [filesExtension({ fetch }), browserExtension({} as BrowserToolsOptions, { pageCode: true })].flatMap((extension) => extension.tools ?? []);

function read(name: string, given: Record<string, unknown>) {
	const tool = tools.find((tool) => tool.name === name)!;
	const args = tool.prepareArguments ? tool.prepareArguments(given) : given;
	return validateToolArguments(tool as never, { type: "toolCall", id: "1", name, arguments: args as never });
}

test("arguments whose meaning is plain are read as meant", () => {
	const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
		["page_snapshot", { ref: "", selector: "", find: "", tabId: 0 }, {}],
		["page_snapshot", { limit: 100, offset: 5 }, { maxChars: 100, textOffset: 5 }],
		["page_inspect", { ref: "[b1]", include: [], styles: [] }, { ref: "b1" }],
		["page_click", { at: { x: 1, y: 2 }, count: 0 }, { at: [1, 2] }],
		["page_scroll", { at: "", pixels: 0 }, {}],
		["page_type", { ref: "b1", text: "" }, { at: "b1", text: "" }],
		["page_select", { ref: "b1", value: "x" }, { at: "b1", option: "x" }],
		["page_wait", { selector: "", text: "Done", timeoutMs: 3000 }, { text: "Done", timeoutMs: 3000 }],
		["tab_navigate", { url: "a.example", history: "" }, { url: "a.example" }],
		["page_screenshot", { region: [], saveTo: "" }, {}],
		["fetch", { url: "https://a.example", method: "get", saveTo: "" }, { url: "https://a.example", method: "GET" }],
		["read_text", { path: "a", maxChars: 10 }, { path: "a", limit: 10 }],
	];
	for (const [name, given, meant] of cases) assert.deepEqual(read(name, given), meant, `${name} ${JSON.stringify(given)}`);
});

test("an action's target is never guessed, and unknown arguments are answered with the known ones", () => {
	assert.deepEqual(read("page_type", { ref: "", text: "secret" }), { at: "", text: "secret" }, "not typed into whatever has the focus");
	assert.deepEqual(read("page_dialog", { accept: true, text: "" }), { accept: true, text: "" }, "not the prompt's default");
	assert.deepEqual(read("tab_close", { tabId: 0 }), { tabId: 0 }, "not the current tab");
	assert.throws(() => read("tab_close", {}), /tab_close needs tabId\..*Pass tabId as a number from tabs_list/);
	assert.throws(() => read("page_scroll", { direction: "down" }), /page_scroll has no argument direction\. It takes at, pixels, tabId\./);
	assert.throws(() => read("page_click", { button: "left" }), /page_click needs at\. It takes at \(required\), button,/);
	assert.throws(() => read("page_wait", { text: "Done", timeout: 10 }), /has no argument timeout\. .* Pass timeoutMs, in milliseconds\./, "not read as 10 ms");
	assert.throws(() => read("read", { path: "a", maxChars: 9 }), /read has no argument maxChars\. It takes path \(required\), offset, limit\./);
	assert.throws(() => read("edit", { path: "a", edits: [{ oldText: "a", newText: "b", replaceAll: true }] }), /replaceAll/);
	assert.deepEqual(read("edit", { path: "a", oldText: "a", newText: "b" }), { path: "a", edits: [{ oldText: "a", newText: "b" }] });
});
