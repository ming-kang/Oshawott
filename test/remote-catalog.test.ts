import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type AnyModel, type Api, createModels, createProvider, InMemoryCredentialStore, InMemoryModelsStore, type Model, PI_AI_VERSION,
} from "@earendil-works/pi-ai";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { withRemoteCatalog } from "../src/engine/remote-catalog.ts";

const RELEASED = Date.parse("2026-12-11T00:00:00Z");
const PUBLISHED = "Tue, 22 Dec 2026 00:00:00 GMT";

const model = (id: string, contextWindow = 100_000): Model<Api> => ({
	id, name: id, api: "openai-responses", provider: "acme", baseUrl: "https://acme.test/v1", reasoning: false, input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow, maxTokens: 8_000,
});

type Personalize = NonNullable<Parameters<typeof withRemoteCatalog>[1]["personalize"]>;

async function fixture(options: { personalize?: Personalize } = {}) {
	const requests: Request[] = [];
	const modelsStore = new InMemoryModelsStore();
	const credentials = new InMemoryCredentialStore();
	await credentials.modify("acme", async () => ({ type: "api_key", key: "key-1" }));
	const world = {
		requests, modelsStore, credentials,
		respond: (): Response => { throw new TypeError("Failed to fetch"); },
		start(bundledAt = RELEASED) {
			const models = createModels({ credentials, modelsStore });
			models.setProvider(withRemoteCatalog(createProvider({
				id: "acme", name: "Acme", baseUrl: "https://acme.test/v1", models: [model("retired"), model("updated")], api: openAIResponsesApi(),
				auth: { apiKey: { name: "key", resolve: async ({ credential }) => credential?.key ? { auth: { apiKey: credential.key }, source: "stored" } : undefined } },
			}), {
				...options, bundledAt,
				fetch: async (input, init) => {
					requests.push(new Request(input as string, init));
					return world.respond();
				},
			}));
			return {
				refresh: async (refresh: Parameters<typeof models.refresh>[0]) => (await models.refresh(refresh)).errors.get("acme"),
				listed: () => models.getModels("acme").map(({ id, contextWindow }) => [id, contextWindow]),
			};
		},
		due: async () => modelsStore.write("acme", { ...(await modelsStore.read("acme"))!, checkedAt: 0 }),
	};
	return world;
}

const catalog = (models: unknown[], etag = '"v1"') => () => Response.json(models, { headers: { "last-modified": PUBLISHED, etag } });

test("a newer pi.dev catalog updates the bundled models, is kept offline and is only revalidated when due", async () => {
	const world = await fixture();
	const first = world.start();
	world.respond = catalog([model("added"), model("updated", 200_000), { id: "malformed" }, { ...model("painter"), type: "image" }]);
	assert.equal(await first.refresh({}), undefined);
	const updated = [["added", 100_000], ["updated", 200_000], ["retired", 100_000]];
	assert.deepEqual(first.listed(), updated);
	const url = new URL(world.requests[0]!.url);
	assert.equal(url.pathname, "/api/models/providers/acme");
	assert.equal(url.searchParams.get("pi-version"), PI_AI_VERSION, "pi.dev picks the catalog this Pi-AI version can run");

	const restarted = world.start();
	await restarted.refresh({ allowNetwork: false });
	assert.deepEqual(restarted.listed(), updated);
	await restarted.refresh({});
	assert.equal(world.requests.length, 1, "a recent check is not repeated");

	await world.due();
	world.respond = () => new Response(null, { status: 304 });
	await restarted.refresh({});
	assert.equal(world.requests[1]!.headers.get("if-none-match"), '"v1"');
	assert.deepEqual(restarted.listed(), updated);
	await restarted.refresh({});
	assert.equal(world.requests.length, 2, "an unchanged catalog counts as checked");

	world.respond = () => new Response(null, { status: 503 });
	assert.match(String(await restarted.refresh({ force: true })), /HTTP 503/);
	assert.deepEqual(restarted.listed(), updated, "a failure keeps the models");

	const upgraded = world.start(Date.parse(PUBLISHED) + 1);
	await upgraded.refresh({ allowNetwork: false });
	assert.deepEqual(upgraded.listed(), [["retired", 100_000], ["updated", 100_000]], "a release with newer models drops the stored catalog");
});

test("a personal catalog follows its key, and a failed change of key is checked again", async () => {
	const keys: unknown[] = [];
	const world = await fixture({
		personalize: async (models: readonly AnyModel[], { credential }) => {
			const key = credential?.type === "api_key" ? credential.key : undefined;
			keys.push(key);
			return models.filter((model) => model.id === (key === "key-1" ? "added" : "retired"));
		},
	});
	const acme = world.start();
	world.respond = catalog([model("added")]);
	await acme.refresh({});
	assert.deepEqual(acme.listed(), [["added", 100_000]]);

	await world.credentials.modify("acme", async () => ({ type: "api_key", key: "key-2" }));
	const published = world.respond;
	world.respond = () => new Response(null, { status: 503 });
	assert.ok(await acme.refresh({ force: true }));
	world.respond = published;
	await acme.refresh({});
	assert.deepEqual(acme.listed(), [["retired", 100_000]]);
	assert.deepEqual(keys, ["key-1", "key-2"]);
});
