import assert from "node:assert/strict";
import { test } from "node:test";
import { type TaskId, type ToolExecutionResult, type ToolHooks, ToolTask } from "@earendil-works/pi-durable";
import { toolErrorReport, toolErrorsExtension } from "../src/engine/tool-errors.ts";
import { context } from "./support/world.ts";

function harnessOfErrors() {
	const doc = { total: 0, errors: [] as Record<string, unknown>[] };
	let clock = 1_700_000_000_000;
	const extension = toolErrorsExtension({
		commit: async (change) => change({ doc: async () => doc } as never),
	});
	const hook = extension.hooks!.find((item) => item.task === ToolTask.definition.name)!;
	const afterTool = (hook.handlers as ToolHooks).afterTool;
	const fire = async (overrides: {
		name: string; args?: Record<string, unknown>; result: Partial<ToolExecutionResult>;
		taskId?: number; conversationId?: number; parentTaskId?: number;
	}) => {
		const taskId = (overrides.taskId ?? 10) as TaskId;
		const api = {
			taskId, conversationId: overrides.conversationId ?? 1,
			snapshot: async () => ({ model: { provider: "test", modelId: "m1" } }), now: () => ++clock,
		} as unknown as Parameters<ToolHooks["afterTool"]>[2];
		const call = {
			id: `t${clock}`, name: overrides.name, arguments: overrides.args ?? {},
			...(overrides.parentTaskId !== undefined ? { parent: { taskId: overrides.parentTaskId as TaskId, callId: "n1" } } : {}),
		} as Parameters<ToolHooks["afterTool"]>[0];
		const result = { isError: true, output: [], ...overrides.result } as ToolExecutionResult;
		await afterTool(call, result, api, context);
	};
	return { doc, fire, report: () => toolErrorReport(doc as unknown as { total: number; errors: never[] }) };
}

const failure = (code: string, message: string) => ({ isError: true, diagnostics: [{ severity: "error" as const, code, message }] });

test("a tool failure that escapes a script is recorded once and marked scriptAborted", async () => {
	const h = harnessOfErrors();
	const message = 'No element matches article:has(a[href="https://private.example/x"]).';
	await h.fire({ name: "page_inspect", parentTaskId: 42, args: { selector: 'article:has(a[href="https://private.example/x"])' }, result: failure("tool_error", message) });
	await h.fire({
		name: "codemode", taskId: 42, args: { code: "await tools.page_inspect({ selector: 'x' })" },
		result: { output: [{ type: "text", text: `Script failed\nWall time 0.1 seconds\nOutput:\nScript error:\nError: ${message}\n\nTool calls made before the failure (they are not undone): page_inspect (error)` }] },
	});
	const report = h.report();
	assert.equal(report.total, 1, "the script wrapper is not counted as a second incident");
	assert.equal(report.errors.length, 1);
	assert.equal(report.errors[0]!.script, true);
	assert.equal(report.errors[0]!.scriptAborted, true);
	assert.equal(report.errors[0]!.kind, "expected");
	assert.doesNotMatch(JSON.stringify(report), /private\.example\/x/);
	assert.equal(report.summary.length, 1);
	assert.equal(report.summary[0]!.count, 1);
});

test("script syntax errors capture the failing source line with literals masked, and omit code from arguments", async () => {
	const h = harnessOfErrors();
	const code = "const x = 1;\nconst r = await tools.read({ path: 'private-name.txt' });\nreturn x;";
	await h.fire({
		name: "codemode", args: { code },
		result: { output: [{ type: "text", text: "Script failed\nWall time 0.1 seconds\nOutput:\nScript error:\nSyntaxError: expecting ';'\n    at <anonymous> (codemode.js:2:5)\n\nNo tool calls were made." }] },
	});
	const report = h.report();
	const entry = report.errors[0]!;
	assert.equal(entry.code, "script_error");
	assert.equal(entry.line, 2);
	assert.ok(entry.snippet?.includes("tools.read"), entry.snippet);
	assert.doesNotMatch(JSON.stringify(report), /private-name\.txt/);
	assert.deepEqual(entry.arguments, {});
	assert.deepEqual(entry.sizes, { code: code.length });
});

test("bash failures record exitCode and a redacted stderr tail; nested fields never leak their string values", async () => {
	const h = harnessOfErrors();
	await h.fire({
		name: "bash", args: { command: "grep 'secret needle' /workspace/private.txt" },
		result: {
			...failure("exit_code", "Command exited with code 2"),
			structuredOutput: { exitCode: 2, output: "grep: 'secret needle': bad pattern at https://api.example/search?q=hunter2\n" },
		},
	});
	await h.fire({
		name: "page_extract", args: { fields: { title: "USER PRIVATE TITLE", price: ".price" } },
		result: failure("tool_error", "Could not read USER PRIVATE TITLE"),
	});
	const report = h.report();
	const bash = report.errors.find((error) => error.tool === "bash")!;
	assert.equal(bash.exitCode, 2);
	assert.match(bash.snippet ?? "", /bad pattern/);
	assert.doesNotMatch(JSON.stringify(report), /hunter2|secret needle/);
	const extract = report.errors.find((error) => error.tool === "page_extract")!;
	assert.deepEqual(extract.arguments.fields, ["title", "price"]);
	assert.doesNotMatch(JSON.stringify(report), /USER PRIVATE TITLE/);
});

test("summary groups exact refs without mangling hosts or codes, and ranks unexpected before expected", async () => {
	const h = harnessOfErrors();
	for (const ref of ["e206", "e207"]) {
		await h.fire({ name: "page_click", args: { at: ref }, result: failure("tool_error", `${ref} (button "Go") is no longer on the page.`) });
	}
	for (const host of ["lh3", "lh4"]) {
		await h.fire({ name: "fetch", args: { url: `https://${host}.googleusercontent.com/a.png` }, result: failure("tool_error", `Could not fetch ${host}.googleusercontent.com: NetworkError — unreachable`) });
	}
	for (let index = 0; index < 4; index++) {
		await h.fire({ name: "page_inspect", args: { selector: "table" }, result: failure("tool_error", "No element matches table.") });
	}
	const report = h.report();
	const clicks = report.summary.find((group) => group.tool === "page_click")!;
	assert.equal(clicks.count, 2);
	assert.equal(clicks.message, '<ref> (button "…") is no longer on the page.');
	const hosts = report.summary.filter((group) => group.tool === "fetch").map((group) => group.message).sort();
	assert.deepEqual(hosts.length, 2);
	assert.ok(hosts[0]!.includes("lh3.googleusercontent.com"), hosts[0]);
	assert.equal(report.summary.at(-1)!.kind, "expected", "selector misses rank below real failures");
});
