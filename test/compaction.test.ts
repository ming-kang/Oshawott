import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type AssistantMessage, contentText, createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore, type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { until } from "./support/wait.ts";
import { connectPanel, context, openEngine, serveBrowser, useModel, versionSummary } from "./support/world.ts";

const tokens = (count: number) => "word".repeat(count);

type Request = { kind: "turn" | "cached summary" | "own summary"; messages: TranscriptContext["messages"]; text: string; sessionId?: string };

/** Sends each text in turn to a model with `contextWindow`, and returns every request it got. */
async function converse(contextWindow: number, texts: readonly string[], summarize: () => AssistantMessage): Promise<Request[]> {
	const requests: Request[] = [];
	const faux = fauxProvider({ models: [{ id: "faux-1", contextWindow }] });
	const respond = (request: TranscriptContext, options?: SimpleStreamOptions) => {
		const text = request.messages.map((message) => message.role === "system" ? JSON.stringify(message) : contentText(message.content)).join("\n");
		const kind = text.includes("<kept-start>") ? "cached summary" : text.includes("context summarization assistant") ? "own summary" : "turn";
		requests.push({ kind, messages: [...request.messages], text, sessionId: options?.sessionId });
		return kind === "turn" ? fauxAssistantMessage(`Answer ${requests.length}`) : kind === "cached summary" ? summarize() : fauxAssistantMessage("Summary by the harness");
	};
	faux.setResponses(Array.from({ length: texts.length * 3 }, () => respond));
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(faux.provider);
	const broker = await serveBrowser();
	const engine = await openEngine(broker, { models });
	const panel = await connectPanel(engine);
	try {
		await useModel(panel.settings, faux);
		const id = await panel.chats.createChat({}, context);
		const chat = await panel.chat(id);
		for (const [index, text] of texts.entries()) {
			await chat.send({ text, requestId: `turn-${index}` }, context);
			await until(() => requests.filter((request) => request.kind === "turn").length === index + 1 && versionSummary(panel.chats, id)?.status === "idle"
				&& !chat.view.value?.docs["pi.live"]?.compactions ? true : undefined, `turn ${index + 1}`);
		}
		return requests;
	} finally {
		await panel.close();
		await engine.close();
		await broker.close(context);
	}
}

test("a chat nearing 400K tokens on a 1M model is summarized from its cached context", async () => {
	const requests = await converse(1_000_000, ["First task", `First page ${tokens(230_000)}`, `Second page ${tokens(140_000)}`, "Carry on"], () => fauxAssistantMessage("The first task is done"));
	assert.deepEqual(requests.map((request) => request.kind).sort(), ["cached summary", "turn", "turn", "turn", "turn"], "230K tokens still fit, 370K do not");
	const [, , third, last] = requests.filter((request) => request.kind === "turn") as [Request, Request, Request, Request];
	const summary = requests.find((request) => request.kind === "cached summary")!;
	assert.deepEqual(summary.messages.slice(0, third.messages.length), third.messages);
	assert.ok(summary.sessionId);
	assert.equal(summary.sessionId, third.sessionId);
	assert.match(summary.text, /<kept-start>\nSecond page /);
	assert.match(last.text, /The first task is done/);
	assert.doesNotMatch(last.text, /First task|First page/);
	assert.match(last.text, /Second page/);
});

test("on a small model the harness writes the summary when the cached request yields none", async () => {
	const requests = await converse(32_000, ["First task", `First page ${tokens(14_000)}`, `Second page ${tokens(10_000)}`, "Carry on"], () => fauxAssistantMessage(fauxToolCall("page_snapshot", {}), { stopReason: "toolUse" }));
	assert.equal(requests.filter((request) => request.kind === "cached summary").length, 1);
	assert.equal(requests.filter((request) => request.kind === "own summary").length, 1);
	assert.match(requests.at(-1)!.text, /Summary by the harness/);
	assert.doesNotMatch(requests.at(-1)!.text, /First task|First page/);
});
