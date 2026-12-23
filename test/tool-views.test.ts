import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCodemodeResult } from "../src/panel/tool-views/codemode.ts";
import { toolLook, toolViewFor } from "../src/panel/tool-views/index.ts";
import { chatFilePath } from "../src/panel/tool-views/view.ts";

test("an unknown tool falls back to its raw name and the generic icon", () => {
	const look = toolLook("some_future_tool", { anything: 1 });
	assert.equal(look.icon, "tool");
	assert.equal(look.label, "some_future_tool");
	assert.equal(look.meta, undefined);
	assert.equal(toolViewFor("some_future_tool"), undefined);
	assert.equal(toolViewFor("constructor"), undefined, "inherited keys are not tools");
});

test("an action names the element it touched and keeps its input", () => {
	const touched = (role: string, name: string) => ({ text: "Done.", isError: false, details: { kind: "page_action", element: { role, name } } });
	const email = touched("textbox", "Email");
	assert.equal(toolViewFor("page_click")?.resultMeta?.(email, "p1.e4"), "Email (textbox)");
	assert.equal(toolViewFor("page_type")?.resultMeta?.(email, "“a@b.c”"), "Email (textbox) · “a@b.c”");
	assert.equal(toolViewFor("page_click")?.resultMeta?.(touched("button", ""), "p1.e4"), "button");
	assert.equal(toolViewFor("page_scroll")?.resultMeta?.({ text: "Done.", isError: false }, "300px"), undefined, "without an element the card keeps the argument summary");
});

test("the wait result stays readable after the target tab changes sites", () => {
	const result = { text: 'The target tab changed sites.\n{"ok":true}', isError: false, details: { kind: "page_wait", ok: true, detail: "" } };
	assert.notEqual(toolViewFor("page_wait")?.resultMeta?.(result, "#ready"), undefined);
});

test("relative and absolute tool paths name the same chat file, and none leaves the workspace", () => {
	for (const path of ["out/100% 报告.md", "./out/100% 报告.md", "/workspace/out/100% 报告.md"]) assert.equal(chatFilePath(path), "out/100% 报告.md");
	for (const path of ["../a.md", "/etc/passwd", "/workspace/", undefined]) assert.equal(chatFilePath(path), undefined);
});

test("the codemode result header parses into status and output", () => {
	const done = parseCodemodeResult('Script completed\nWall time 1.5 seconds\nOutput:\n{"a":1}');
	assert.deepEqual(done, { ok: true, output: '{"a":1}' });
	const failed = parseCodemodeResult("Script failed\nWall time 0.2 seconds\nOutput:\nError: boom\n    at run");
	assert.equal(failed?.ok, false);
	assert.equal(failed?.output, "Error: boom\n    at run");
	assert.equal(parseCodemodeResult("Script sandbox failed: QuickJS died"), undefined);
});
