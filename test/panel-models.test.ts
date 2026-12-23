import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { transformSync } from "esbuild";
import { createModels, fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import type { ProviderSummary } from "../src/contracts/chat.ts";
import { clampThinking, newChatModel, supportedThinkingLevels } from "../src/panel/models.ts";
import { endpointUrl } from "../src/panel/provider-utils.ts";
import { deferred, until } from "./support/wait.ts";

const model = (id: string, name: string, vision: boolean): ProviderSummary["models"][number] => ({
	id, name, vision, contextWindow: 128_000, maxTokens: 16_384, thinkingLevels: ["off"],
});
const provider = (id: string, name: string, configured: boolean, models: ProviderSummary["models"]): ProviderSummary => ({
	id, name, kind: "builtin", baseUrl: "https://example.test/v1", api: null, configured, auth: configured ? "api_key" : null, apiKey: true, oauth: null, models, refreshing: false, discoveryError: null,
});
const providers: ProviderSummary[] = [
	provider("offline", "Offline", false, [model("unavailable", "Unavailable", false)]),
	provider("empty", "Empty", true, []),
	provider("first", "First", true, [model("one", "Model One", true), model("two", "Model Two", false)]),
	provider("second", "Second", true, [model("three", "Model Three", true)]),
];

test("new-chat fallback skips disconnected providers and missing models", () => {
	assert.deepEqual(newChatModel(providers, undefined), { provider: "first", modelId: "one" });
	assert.deepEqual(newChatModel(providers, { provider: "offline", modelId: "unavailable" }), { provider: "first", modelId: "one" });
	assert.deepEqual(newChatModel(providers, { provider: "second", modelId: "gone" }), { provider: "first", modelId: "one" });
	const choice = { provider: "second", modelId: "three" };
	assert.equal(newChatModel(providers, choice), choice);
});

test("new chats have no sendable model without a connected catalog", () => {
	const choice = { provider: "offline", modelId: "unavailable" };
	assert.equal(newChatModel([], choice), undefined);
	assert.equal(newChatModel([providers[1]!], undefined), undefined);
	assert.equal(newChatModel([], undefined), undefined);
});

test("thinking choices come from the selected model and clamp to a supported level", () => {
	const reasoning = { ...model("reasoning", "Reasoning", false), thinkingLevels: ["off", "low", "high"] as ("off" | "low" | "high")[] };
	const list = [provider("reasoning", "Reasoning", true, [reasoning])];
	const ref = { provider: "reasoning", modelId: "reasoning" };
	assert.deepEqual(supportedThinkingLevels(list, ref), ["off", "low", "high"]);
	assert.equal(clampThinking(supportedThinkingLevels(list, ref), "high"), "high");
	assert.equal(clampThinking(supportedThinkingLevels(list, ref), "medium"), "high");
	assert.equal(clampThinking(supportedThinkingLevels(list, ref), "minimal"), "low");
	assert.equal(clampThinking(["off"], "max"), "off");
});

test("endpoints drop trailing slashes, and the /v1 that the Anthropic client appends itself", () => {
	assert.equal(endpointUrl("anthropic-messages", " https://api.example.com/v1/ "), "https://api.example.com");
	assert.equal(endpointUrl("anthropic-messages", "https://api.example.com/proxy/v1"), "https://api.example.com/proxy");
	assert.equal(endpointUrl("anthropic-messages", "https://v1"), "https://v1");
	assert.equal(endpointUrl("openai-responses", "https://api.example.com/v1/"), "https://api.example.com/v1");
	for (const value of ["", "api.example.com", "ftp://api.example.com", "https://user@api.example.com", "https://api.example.com?a=1"]) {
		assert.equal(endpointUrl("openai-completions", value), undefined);
	}
});

test("panel sends request missing access synchronously only for usable models and preserve drafts when the chat model disappears", async () => {
	const listeners = new Set<() => void>();
	const event = { addListener: (listener: () => void) => listeners.add(listener), removeListener: (listener: () => void) => listeners.delete(listener) };
	const starting = deferred();
	const connecting = deferred();
	let granted = false;
	let requests = 0;
	let result = Promise.withResolvers<boolean>();
	const scope = globalThis as typeof globalThis & { browser?: unknown };
	scope.browser = {
		permissions: {
			contains: async () => granted,
			request: (permissions: { origins: string[] }) => {
				assert.deepEqual(permissions, { origins: ["<all_urls>"] });
				requests++;
				return result.promise;
			},
			onAdded: event, onRemoved: event,
		},
		tabs: { query: async () => [], onActivated: event, onUpdated: event, onRemoved: event },
		runtime: { sendMessage: () => { starting.resolve(); return connecting.promise; } },
	};
	const events = new EventTarget();
	Object.assign(globalThis, {
		addEventListener: events.addEventListener.bind(events),
		requestAnimationFrame: (callback: FrameRequestCallback) => {
			queueMicrotask(() => callback(performance.now()));
			return 0;
		},
	});
	const jsx = registerHooks({ load(url, context, next) {
		if (!url.endsWith(".tsx")) return next(url, context);
		return { format: "module", shortCircuit: true, source: transformSync(readFileSync(new URL(url), "utf8"), {
			loader: "tsx", jsx: "automatic", jsxImportSource: "vue",
		}).code };
	} });
	const { PanelController } = await import("../src/panel/controller.ts");
	jsx.deregister();
	const { connectPanel, context, openEngine, serveBrowser, useModel } = await import("./support/world.ts");
	const broker = await serveBrowser();
	const faux = fauxProvider({ models: [{ id: "faux-1", name: "Faux" }] });
	faux.setResponses(["First", "Second", "Third"].map(text => fauxAssistantMessage(text)));
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(faux.provider);
	const engine = await openEngine(broker, { models });
	const panel = await connectPanel(engine);
	try {
		await useModel(panel.workspace, faux);
		await panel.workspace.setPreference({ key: "autoTitle", enabled: false }, context);
		const controller = new PanelController(panel.host);
		controller.session.attachWorkspace(panel.workspace);
		await controller.store.attachWorkspace(panel.workspace, async () => {});
		void controller.start();
		await starting.promise;
		controller.composer.text = "Before load";
		await controller.send();
		assert.equal(requests, 0);
		controller.session.markLoaded();
		for (const empty of ["", " \n\t "]) {
			controller.composer.text = empty;
			const sending = controller.send();
			assert.equal(requests, 0, "empty sends must not request permission");
			await sending;
			assert.equal(controller.session.id, undefined);
		}
		for (const mode of ["pending", "granted", "rejected"]) {
			granted = mode === "granted";
			for (const listener of listeners) listener();
			await Promise.resolve();
			requests = 0;
			result = Promise.withResolvers<boolean>();
			const configuring = deferred();
			Object.defineProperty(controller.session, "configuring", { configurable: true, value: configuring.promise });
			controller.composer.text = `Send with ${mode} access`;
			const sending = controller.send();
			assert.equal(requests, granted ? 0 : 1, "permission request must precede the configuration await");
			if (mode === "rejected") result.reject(new Error("Permission request rejected"));
			configuring.resolve();
			await until(() => controller.composer.text === "" && !controller.store.sending.value, "send without waiting for permission");
			await sending;
			assert.notEqual(controller.session.id, undefined);
			result.resolve(false);
			Reflect.deleteProperty(controller.session, "configuring");
		}
		const original = controller.store.model.value!;
		const catalog = controller.store.providers.value;
		const current = catalog.find((item) => item.id === original.provider)!;
		const other = providers[2]!;
		controller.composer.text = "Keep this draft";
		const files = [{ id: "note", name: "note.txt", mimeType: "text/plain", data: new Uint8Array([72, 105]) }];
		controller.composer.attachments.restore(files);
		const entry = controller.session.view!.entries[0]!.id;
		requests = 0;
		for (const unavailable of [[{ ...current, configured: false }, other], [{ ...current, models: other.models }, other], []]) {
			controller.store.providers.value = unavailable;
			assert.deepEqual(controller.store.model.value, original);
			assert.equal(controller.store.configuration.value, undefined);
			await controller.send();
			await controller.send("Suggestion");
			await controller.retry();
			assert.equal(await controller.fork(entry), undefined);
			assert.equal(await controller.fork(entry, "Edited"), undefined);
			assert.equal(controller.composer.text, "Keep this draft");
			assert.deepEqual(controller.composer.pending(), files);
			assert.equal(requests, 0);
		}
		controller.store.providers.value = catalog;
		assert.deepEqual(controller.store.configuration.value?.model, original);
	} finally {
		await panel.close();
		await engine.close();
		await broker.close(context);
	}
});
