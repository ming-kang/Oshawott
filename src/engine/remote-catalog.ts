import {
	type AnyModel, type Api, isModelType, type Model, type ModelsStoreEntry, PI_AI_VERSION, type Provider, type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { readBody } from "../lib/bytes.ts";

const CATALOG_URL = "https://pi.dev/api/models/providers/";
const CHECK_INTERVAL_MS = 4 * 60 * 60_000;
const TIMEOUT_MS = 15_000;
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;

interface RemoteCatalogOptions {
	/** When the bundled models were generated; an older remote catalog is ignored. */
	readonly bundledAt: number;
	/** Narrows the catalog to what the user's credential may use. */
	readonly personalize?: (catalog: readonly AnyModel[], context: RefreshModelsContext) => Promise<readonly AnyModel[]>;
	readonly fetch?: typeof fetch;
}

/** Catalogs are stored, so one malformed model let through would break the provider list on every start. */
function isChatModel(value: unknown): value is Model<Api> {
	if (typeof value !== "object" || value === null) return false;
	const { type = "chat", id, name, api, baseUrl, input, cost, contextWindow, maxTokens } = value as Partial<Model<Api>>;
	return type === "chat" && [id, name, api, baseUrl].every((text) => typeof text === "string" && text !== "")
		&& Array.isArray(input) && typeof cost === "object" && cost !== null
		&& Number.isSafeInteger(contextWindow) && Number.isSafeInteger(maxTokens);
}

async function readCatalog(provider: string, response: Response): Promise<ModelsStoreEntry> {
	const body: unknown = JSON.parse(new TextDecoder().decode(await readBody(response, MAX_CATALOG_BYTES)));
	if (!Array.isArray(body)) throw new Error(`pi.dev sent an invalid model catalog for ${provider}.`);
	return {
		models: body.filter(isChatModel).map((model) => ({ ...model, provider })),
		lastModified: Date.parse(response.headers.get("last-modified") ?? "") || 0,
		etag: response.headers.get("etag") ?? undefined,
	};
}

/** Keeps a built-in provider's chat models current between releases with the catalog pi.dev publishes for this Pi-AI version. */
export function withRemoteCatalog(provider: Provider, { bundledAt, personalize, fetch: fetcher = fetch }: RemoteCatalogOptions): Provider {
	const bundled = provider.getModels();
	const otherTypes = (provider.getAllModels?.() ?? []).filter((model) => !isModelType(model, "chat"));
	let current = bundled;

	const chatModels = (models: readonly AnyModel[]) => models.filter((model) => isModelType(model, "chat"));
	const merge = ({ models, lastModified = 0 }: ModelsStoreEntry) => {
		if (lastModified <= bundledAt) return bundled;
		const listed = new Set(models.map((model) => model.id));
		return [...chatModels(models), ...bundled.filter((model) => !listed.has(model.id))];
	};
	const show = (entry: ModelsStoreEntry | undefined) => {
		if (!entry?.models.length) current = bundled;
		else current = personalize ? chatModels(entry.models) : merge(entry);
	};

	return {
		...provider,
		getModels: () => current,
		getAllModels: () => [...current, ...otherTypes],
		// Only a personal list needs the credential; for pi.dev an expired sign-in must not fail the refresh.
		refreshModelsAuth: personalize ? "credential" : "configured",
		refreshModels: async (context) => {
			const { stored, force, signal } = context;
			if (!await context.publish({ update: () => show(stored) }) || !context.allowNetwork) return;
			if (!force && Date.now() - (stored?.checkedAt ?? 0) < CHECK_INTERVAL_MS) return;
			// A new key forces a refresh. If that fails, the previous key's list must not count as checked.
			if (personalize && force && stored) await context.publish({ persist: { ...stored, checkedAt: 0 } });

			const etag = !personalize && stored?.models.length ? stored.etag : undefined;
			// A browser cannot set `User-Agent`, where Pi puts its version; without one pi.dev may list models this Pi-AI cannot run.
			const response = await fetcher(`${CATALOG_URL}${encodeURIComponent(provider.id)}?types=chat&pi-version=${PI_AI_VERSION}`, {
				headers: { accept: "application/json", ...(etag ? { "if-none-match": etag } : {}) },
				signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
				cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
			});
			if (response.status === 304 && stored) {
				await context.publish({ persist: { ...stored, checkedAt: Date.now() } });
				return;
			}
			if (!response.ok && response.status !== 404) throw new Error(`pi.dev answered HTTP ${response.status} for the ${provider.id} models.`);
			const catalog = response.ok ? await readCatalog(provider.id, response) : { models: [] };
			const entry = {
				...catalog, checkedAt: Date.now(),
				...(personalize ? { models: await personalize(merge(catalog), context) } : {}),
			};
			await context.publish({ persist: entry, update: () => show(entry) });
		},
	};
}
