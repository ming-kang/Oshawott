import {
	createProvider, getSupportedThinkingLevels, type Api, type CredentialStore, type Model, type ModelsStore, type MutableModels, type Provider,
	type ProviderStreams,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { AgentDoc, type Conversation, type ConversationId, type Harness } from "@earendil-works/pi-durable";
import type {
	ChatConfiguration, ModelApi, ProbeModelsResult, ProviderProfile, ProviderRemoval, ProviderSummary, ProviderUsage,
} from "../contracts/providers.ts";
import { BACKGROUND_CONTEXT, type Context } from "../lib/chord.ts";
import { problem } from "../lib/problems.ts";
import { KeyedSerial, Serial } from "../lib/serial.ts";
import { configureChat, configureDefault } from "./configuration.ts";
import { ChatsDoc, ProvidersDoc, SettingsDoc } from "./docs.ts";
import type { LoginSessions } from "./oauth.ts";
import { modelFromConfig, normalizeProfile, probeProviderModels } from "./provider-discovery.ts";
import { providerUsage, sameUsage } from "./provider-usage.ts";
import { Published } from "./published.ts";

interface ProvidersServices {
	readonly harness: Harness;
	readonly models: MutableModels;
	readonly credentials: CredentialStore;
	readonly modelsStore?: ModelsStore;
	readonly logins: LoginSessions;
	readonly fetch?: typeof fetch;
	readonly onError: (error: unknown) => void;
}

const APIS: Record<ModelApi, () => ProviderStreams> = {
	"openai-responses": openAIResponsesApi,
	"anthropic-messages": anthropicMessagesApi,
	"openai-completions": openAICompletionsApi,
};

function customProvider(profile: ProviderProfile): Provider {
	return createProvider({
		id: profile.id,
		name: profile.name,
		baseUrl: profile.baseUrl,
		auth: {
			apiKey: {
				name: `${profile.name} API key`,
				resolve: async ({ credential }) => credential?.key
					? { auth: { apiKey: credential.key }, source: "stored credential" }
					: undefined,
			},
		},
		models: profile.models.map((model) => modelFromConfig(model, profile)),
		api: APIS[profile.api](),
	});
}

function apiKey(key: string): string {
	const trimmed = key.trim();
	if (!trimmed) throw problem("problem.key");
	return trimmed;
}

type ProviderSnapshot = { list: ProviderSummary[] };

export class Providers {
	readonly #services: ProvidersServices;
	readonly #profiles = new Map<string, ProviderProfile>();
	readonly #refreshing = new Set<string>();
	readonly #undiscovered = new Set<string>();
	readonly #changes = new Serial();
	readonly #discoveries = new KeyedSerial<string>();
	readonly #published = new Published<ProviderSnapshot>({ list: [] });
	#checking: Promise<void> | undefined;
	#revision = 0;

	readonly observe = this.#published.observe.bind(this.#published);

	constructor(services: ProvidersServices) {
		this.#services = services;
	}

	close() {
		this.#published.close();
	}

	async restore(): Promise<void> {
		const { harness, models, modelsStore } = this.#services;
		for (const stored of (await harness.snapshot(ProvidersDoc, BACKGROUND_CONTEXT))?.custom ?? []) {
			const profile = normalizeProfile(stored);
			await modelsStore?.delete(profile.id);
			this.#profiles.set(profile.id, profile);
			models.setProvider(customProvider(profile));
		}
		await models.refresh({ allowNetwork: false });
		void this.#publish();
	}

	configure(target: Conversation, input: ChatConfiguration, ctx: Context) {
		return this.#changes.run(() => target.commit((tx) => configureChat(tx, this.#services.models, target.id, input), ctx));
	}

	setDefault(input: ChatConfiguration, ctx: Context) {
		const { harness, models } = this.#services;
		return this.#changes.run(() => harness.commit(async (tx) => configureDefault(await tx.doc(SettingsDoc), models, input), ctx));
	}

	setApiKey(provider: string, key: string) {
		const { models, credentials, logins } = this.#services;
		return this.#changes.run(async () => {
			if (!models.getProvider(provider)) throw problem("problem.provider", provider);
			logins.cancelProvider(provider);
			await credentials.modify(provider, async () => ({ type: "api_key", key: apiKey(key) }));
			await this.connected(provider);
		});
	}

	/** The connection never waits for the models: until the refresh ends, or if it fails, the known ones serve. */
	async connected(provider: string): Promise<void> {
		await this.#publish();
		void this.#check(provider, true).catch(this.#services.onError);
	}

	removeCredential(input: ProviderRemoval, ctx: Context) {
		return this.#disconnect(input, false, ctx);
	}

	async usage(provider: string, ctx: Context): Promise<ProviderUsage> {
		const { harness } = this.#services;
		const [chats, settings] = await Promise.all([harness.snapshot(ChatsDoc, ctx), harness.snapshot(SettingsDoc, ctx)]);
		return providerUsage(provider, chats!, settings!, async (id) => (await harness.snapshot(AgentDoc, id, ctx))?.model);
	}

	refresh(id: string): Promise<void> {
		return this.#discoveries.run(id, async () => {
			if (!this.#services.models.getProvider(id)) throw problem("problem.provider", id);
			this.#refreshing.add(id);
			void this.#publish();
			try {
				if (!await this.#discover(id, true)) this.#undiscovered.add(id);
			} finally {
				this.#refreshing.delete(id);
				await this.#publish();
			}
		});
	}

	refreshCatalogs(): Promise<void> {
		this.#checking ??= (async () => {
			const connected = (await this.#summaries()).filter((provider) => provider.kind === "builtin" && provider.configured);
			await Promise.all(connected.map((provider) => this.#check(provider.id, false)));
		})().finally(() => { this.#checking = undefined; });
		return this.#checking;
	}

	async probeModels(input: { provider?: string; baseUrl: string; api: ModelApi; key?: string }): Promise<ProbeModelsResult> {
		let key = input.key?.trim() || undefined;
		if (!key && input.provider) {
			const stored = await this.#services.credentials.read(input.provider);
			if (stored?.type === "api_key") key = stored.key;
		}
		return probeProviderModels({ baseUrl: input.baseUrl, api: input.api, key }, this.#services.fetch);
	}

	save(input: ProviderProfile, key: string | undefined, ctx: Context) {
		const { harness, models, credentials, modelsStore, onError } = this.#services;
		return this.#changes.run(async () => {
			const profile = normalizeProfile(input);
			if (!this.#profiles.has(profile.id) && models.getProvider(profile.id)) throw problem("problem.providerId", profile.id);
			const provider = customProvider(profile);
			const available = new Set(profile.models.map((model) => model.id));
			const previousKey = key === undefined ? undefined : await credentials.read(profile.id);
			if (key !== undefined) {
				const stored = apiKey(key);
				await credentials.modify(profile.id, async () => ({ type: "api_key", key: stored }));
			}
			try {
				await harness.commit(async (tx) => {
					const settings = await tx.doc(SettingsDoc);
					if (settings.defaultModel?.provider === profile.id && !available.has(settings.defaultModel.modelId)) settings.defaultModel = null;
					const doc = await tx.doc(ProvidersDoc);
					doc.custom = [...doc.custom.filter((item) => item.id !== profile.id), profile];
				}, ctx);
			} catch (error) {
				if (key !== undefined) {
					if (previousKey) await credentials.modify(profile.id, async () => previousKey);
					else await credentials.delete(profile.id);
				}
				throw error;
			}
			this.#profiles.set(profile.id, profile);
			models.setProvider(provider);
			await modelsStore?.delete(profile.id).catch(onError);
			await this.#publish();
		});
	}

	remove(input: ProviderRemoval, ctx: Context) {
		return this.#disconnect(input, true, ctx);
	}

	#disconnect({ provider: id, replacement, expected }: ProviderRemoval, deleteProfile: boolean, ctx: Context) {
		const { harness, models, credentials, modelsStore, logins, onError } = this.#services;
		return this.#changes.run(async () => {
			if (deleteProfile && !this.#profiles.has(id)) throw problem("problem.customProvider", id);
			if (replacement) {
				if (replacement.provider === id) throw problem("problem.otherProvider");
				const available = await models.getAvailable(replacement.provider);
				if (!available.some((model) => model.id === replacement.modelId)) throw problem("problem.replacement");
			}
			const previous = await credentials.read(id);
			try {
				await harness.commit(async (tx) => {
					const settings = await tx.doc(SettingsDoc);
					const usage = await providerUsage(id, await tx.doc(ChatsDoc), settings, async (chat) => (await tx.doc(AgentDoc, chat)).model);
					if (!sameUsage(expected, usage)) throw problem("problem.usageChanged");
					if (replacement) {
						for (const version of expected.versions) await configureChat(tx, models, version.id as ConversationId, { model: replacement });
					}
					if (usage.defaultModel !== null) {
						if (replacement) configureDefault(settings, models, { model: replacement });
						else settings.defaultModel = null;
					}
					if (deleteProfile) {
						const doc = await tx.doc(ProvidersDoc);
						doc.custom = doc.custom.filter((item) => item.id !== id);
					}
					logins.cancelProvider(id);
					await models.logout(id);
				}, ctx);
			} catch (error) {
				if (previous) await credentials.modify(id, async (current) => current ? undefined : previous);
				throw error;
			}
			if (deleteProfile) {
				this.#profiles.delete(id);
				models.deleteProvider(id);
				await modelsStore?.delete(id).catch(onError);
			}
			await this.#publish();
		});
	}

	async #publish(): Promise<void> {
		const revision = ++this.#revision;
		const list = await this.#summaries();
		if (revision === this.#revision) this.#published.set({ list });
	}

	async #summaries(): Promise<ProviderSummary[]> {
		const { models } = this.#services;
		return Promise.all(models.getProviders().map(async (provider) => {
			const auth = await models.checkAuth(provider.id).catch(() => undefined);
			const profile = this.#profiles.get(provider.id);
			const { apiKey, oauth } = provider.auth;
			const catalog = auth && provider.filterModels
				? await models.getAvailable(provider.id).catch(() => models.getModels(provider.id))
				: models.getModels(provider.id);
			return {
				id: provider.id,
				name: provider.name ?? provider.id,
				kind: profile ? "custom" as const : "builtin" as const,
				baseUrl: provider.baseUrl ?? "",
				api: profile?.api ?? null,
				configured: auth !== undefined,
				auth: auth?.type ?? null,
				apiKey: apiKey !== undefined,
				oauth: oauth ? { label: oauth.loginLabel ?? oauth.name } : null,
				models: catalog.map((model: Model<Api>) => ({
					id: model.id,
					name: model.name ?? model.id,
					vision: model.input.includes("image"),
					contextWindow: model.contextWindow,
					maxTokens: model.maxTokens,
					thinkingLevels: getSupportedThinkingLevels(model),
				})),
				refreshing: this.#refreshing.has(provider.id),
				discoveryFailed: this.#undiscovered.has(provider.id),
			};
		}));
	}

	#check(id: string, force: boolean): Promise<void> {
		return this.#discoveries.run(id, async () => {
			await this.#discover(id, force);
			await this.#publish();
		});
	}

	/** False when the source failed; the provider keeps the models it had. */
	async #discover(id: string, force: boolean): Promise<boolean> {
		const { models, onError } = this.#services;
		const error = (await models.refresh({ providers: [id], force })).errors.get(id);
		if (error) onError(error);
		else this.#undiscovered.delete(id);
		return !error;
	}
}
