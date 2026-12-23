import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { until } from "./support/wait.ts";
import { connectPanel, context, openEngine, serveBrowser } from "./support/world.ts";

test("a stored API key configures its provider until removed, and a failing auth check reads as unconfigured", async () => {
	const credentials = new InMemoryCredentialStore();
	const models = createModels({ credentials });
	for (const provider of ["missing", "broken"]) models.setProvider(fauxProvider({ provider, models: [{ id: "one", name: "One" }] }).provider);
	models.checkAuth = async (id) => {
		if (id === "broken") throw new Error("auth failed");
		return await credentials.read(id) ? { type: "api_key" } : undefined;
	};
	const broker = await serveBrowser();
	const engine = await openEngine(broker, { models, credentials });
	const { providers, close } = await connectPanel(engine);
	const configured = (id: string) => providers.providers.value.find((provider) => provider.id === id)?.configured;
	try {
		await until(() => providers.providers.value.length === 2);
		assert.equal(configured("missing"), false);
		assert.equal(configured("broken"), false);
		await providers.setApiKey({ provider: "missing", key: " test-key " }, context);
		await until(() => configured("missing"), "the key to configure its provider");
		assert.deepEqual(await credentials.read("missing"), { type: "api_key", key: "test-key" });
		await providers.removeCredential({ provider: "missing", expected: { defaultModel: null, versions: [] } }, context);
		await until(() => configured("missing") === false, "the removed key to unconfigure its provider");
		assert.equal(await credentials.read("missing"), undefined);
	} finally {
		await close();
		await engine.close();
		await broker.close(context);
	}
});

test("a new key connects at once while its models load, and only a requested refresh shows a failure", async () => {
	const credentials = new InMemoryCredentialStore();
	const models = createModels({ credentials });
	const { provider } = fauxProvider({ provider: "slow", models: [{ id: "one", name: "One" }] });
	const loads: PromiseWithResolvers<void>[] = [];
	models.setProvider({
		...provider,
		refreshModelsAuth: "configured",
		refreshModels: async ({ allowNetwork }) => {
			if (!allowNetwork) return;
			loads.push(Promise.withResolvers());
			await loads.at(-1)!.promise;
		},
	});
	models.checkAuth = async (id) => await credentials.read(id) ? { type: "api_key" } : undefined;
	const errors: unknown[] = [];
	const broker = await serveBrowser();
	const engine = await openEngine(broker, { models, credentials, onError: (error) => errors.push(error) });
	const { providers, settings, close } = await connectPanel(engine);
	const slow = () => providers.providers.value.find((provider) => provider.id === "slow");
	try {
		await providers.setApiKey({ provider: "slow", key: "key" }, context);
		await until(() => slow()?.configured, "the key to configure its provider");
		await until(() => loads.length === 1, "the models to load");
		assert.equal(slow()?.refreshing, false);
		await settings.setDefaultConfiguration({ model: { provider: "slow", modelId: "one" } }, context);
		loads[0]!.reject(new Error("unreachable"));
		await until(() => errors.length === 1, "the background failure");

		const requested = providers.refreshProvider({ provider: "slow" }, context);
		await until(() => slow()?.refreshing, "the requested refresh");
		assert.equal(slow()?.discoveryFailed, false, "the background failure stays quiet");
		loads[1]!.reject(new Error("unreachable"));
		await requested;
		await until(() => slow()?.discoveryFailed && !slow()?.refreshing, "the requested refresh to fail");
		assert.deepEqual(slow()?.models.map((model) => model.id), ["one"]);

		const checked = providers.refreshCatalogs(context);
		await until(() => loads.length === 3, "the next check");
		loads[2]!.resolve();
		await checked;
		await until(() => slow()?.discoveryFailed === false, "the failure to clear");
	} finally {
		await close();
		await engine.close();
		await broker.close(context);
	}
});
