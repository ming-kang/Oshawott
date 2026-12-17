import {
	clampThinkingLevel, createProvider, getSupportedThinkingLevels, type Api, type CredentialStore, type Model, type ModelsStore,
	type MutableModels, type Provider, type ProviderStreams,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { AgentDoc, configure as configureAgent, type ConversationId, type Harness, InboxDoc, type Tx } from "@earendil-works/pi-durable";
import type {
	ChatConfiguration, ModelApi, ProbeModelsResult, ProviderProfile, ProviderRemoval, ProviderSummary, ProviderUsage, ThinkingLevel,
} from "../contracts/chat.ts";
import { PROVIDER_USAGE_CHANGED } from "../contracts/chat.ts";
import { ChordError, type Context, PluginError } from "../lib/chord.ts";
import { KeyedSerial, Serial } from "../lib/serial.ts";
import { requireContentVision } from "./attachments.ts";
import { ProvidersDoc, WorkspaceDoc } from "./docs.ts";
import type { LoginSessions } from "./oauth.ts";
import { Published } from "./published.ts";
import { modelFromConfig, normalizeProfile, probeProviderModels } from "./provider-discovery.ts";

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

function safeDiscoveryError(error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	if (/^Model discovery (could not reach|failed with HTTP \d{3})/.test(message)) return message;
	if (message === "The provider returned an invalid model list." || message === "The model discovery response is too large.") return message;
	return "Model discovery failed. Check the provider configuration and try again.";
}

function invalid(message: string): never {
	throw new ChordError({ code: "invalid", reason: "args", message });
}

function apiKey(key: string): string {
	const trimmed = key.trim();
	if (!trimmed) invalid("The API key cannot be empty.");
	return trimmed;
}

function usageChanged(): never {
	throw new PluginError(PROVIDER_USAGE_CHANGED, "Provider usage changed. Review the affected chats again.");
}

type ProviderSnapshot = { list: ProviderSummary[] };

/**
 * Providers, their credentials and the models chats point at. Runtime registrations and discovery status live here;
 * Durable owns the persistent custom profiles. Three stores take part in a change (credentials, the Durable profile
 * document, the discovered catalog) and none shares a transaction with another, so every change runs on one line and
 * undoes its earlier steps when a later one fails. Discovery runs on per-provider lines instead, so it never queues
 * behind a slow save. The one provider list every Panel follows is published from here.
 */
export class Providers {
	readonly #services: ProvidersServices;
	readonly #profiles = new Map<string, ProviderProfile>();
	readonly #refreshing = new Set<string>();
	readonly #errors = new Map<string, string>();
	readonly #line = new Serial();
	readonly #lines = new KeyedSerial<string>();
	readonly #published = new Published<ProviderSnapshot>({ list: [] });
	#revision = 0;

	readonly observe = this.#published.observe.bind(this.#published);

	constructor(services: ProvidersServices) {
		this.#services = services;
	}

	close() {
		this.#published.close();
	}

	/** Model choices are validated against the catalog, so they share the line with what changes it. */
	serialize<T>(operation: () => Promise<T>): Promise<T> {
		return this.#line.run(operation);
	}

	/** A model the catalog has and a thinking level it supports; an absent level keeps `previous` as far as the model allows. */
	configuration(input: ChatConfiguration, previous: ThinkingLevel = "off"): Required<ChatConfiguration> {
		const model = this.#services.models.getModel(input.model.provider, input.model.modelId);
		if (!model) invalid(`The selected model ${input.model.modelId} is unavailable. Choose another model.`);
		const thinkingLevel = input.thinkingLevel ?? clampThinkingLevel(model, previous);
		if (!getSupportedThinkingLevels(model).includes(thinkingLevel)) invalid(`${model.name} does not support the ${thinkingLevel} thinking level.`);
		return { model: { ...input.model }, thinkingLevel };
	}

	async configureChat(tx: Tx, id: ConversationId, input: ChatConfiguration) {
		const agent = await tx.doc(AgentDoc, id);
		const configuration = this.configuration(input, agent.thinkingLevel ?? "off");
		const inbox = await tx.doc(InboxDoc, id);
		for (const item of inbox.items) {
			if (item.mode !== "write") requireContentVision(this.#services.models, configuration.model, item.content);
		}
		await configureAgent(tx, id, configuration);
	}

	async restore(inputs: readonly ProviderProfile[]): Promise<void> {
		const { models, modelsStore } = this.#services;
		const profiles = inputs.map(normalizeProfile);
		const ids = new Set(profiles.map((profile) => profile.id));
		for (const id of this.#profiles.keys()) if (!ids.has(id)) models.deleteProvider(id);
		this.#profiles.clear();
		for (const profile of profiles) {
			await modelsStore?.delete(profile.id);
			this.#profiles.set(profile.id, profile);
			models.setProvider(customProvider(profile));
		}
		await models.refresh({ allowNetwork: false });
		// Not awaited: the Engine must not wait for every provider's auth check before it starts.
		void this.#publish();
	}

	setDefault(input: ChatConfiguration, ctx: Context) {
		const { harness } = this.#services;
		return this.serialize(async () => {
			const workspace = await harness.snapshot(WorkspaceDoc, ctx);
			const configuration = this.configuration(input, workspace?.defaultThinkingLevel);
			await harness.commit(async (tx) => {
				const doc = await tx.doc(WorkspaceDoc);
				doc.defaultModel = configuration.model;
				doc.defaultThinkingLevel = configuration.thinkingLevel;
			}, ctx);
		});
	}

	setApiKey(provider: string, key: string) {
		const { models, credentials, logins } = this.#services;
		return this.serialize(async () => {
			if (!models.getProvider(provider)) invalid(`Unknown provider ${provider}.`);
			logins.cancelProvider(provider);
			await credentials.modify(provider, async () => ({ type: "api_key", key: apiKey(key) }));
			await this.#discover(provider);
		});
	}

	/** Signs out; the default and the chats that used the provider move to `replacement`, or the default is cleared. */
	removeCredential(input: ProviderRemoval, ctx: Context) {
		return this.#disconnect(input, false, ctx);
	}

	/** The default and the chats whose model is `provider`'s; each chat once, under its group's title. */
	async usage(provider: string, ctx: Context): Promise<ProviderUsage> {
		const { harness } = this.#services;
		const workspace = await harness.snapshot(WorkspaceDoc, ctx);
		const chats: ProviderUsage["chats"] = [];
		for (const chat of workspace?.chats ?? []) {
			const model = (await harness.snapshot(AgentDoc, chat.id as ConversationId, ctx))?.model;
			if (model?.provider !== provider) continue;
			const root = workspace!.chats.find((item) => item.id === (chat.group ?? chat.id)) ?? chat;
			chats.push({ id: chat.id, group: root.id, title: root.title, modelId: model.modelId });
		}
		const model = workspace?.defaultModel;
		return { defaultModel: model?.provider === provider ? model.modelId : null, chats };
	}

	refresh(provider: string) {
		return this.serialize(() => this.#discover(provider));
	}

	/** Built-in configured providers that have no catalog yet (a first start, or a discovery that failed while offline). */
	async discoverMissing() {
		const missing = (await this.#summaries()).filter((provider) => provider.kind === "builtin" && provider.configured && provider.models.length === 0);
		await Promise.all(missing.map((provider) => this.#discover(provider.id, false)));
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
		return this.serialize(async () => {
			const profile = normalizeProfile(input);
			if (!this.#profiles.has(profile.id) && models.getProvider(profile.id)) invalid(`Provider ID ${profile.id} is already in use.`);
			const provider = customProvider(profile);
			const available = new Set(profile.models.map((model) => model.id));
			const previousKey = key === undefined ? undefined : await credentials.read(profile.id);
			if (key !== undefined) {
				const stored = apiKey(key);
				await credentials.modify(profile.id, async () => ({ type: "api_key", key: stored }));
			}
			try {
				await harness.commit(async (tx) => {
					// A chat keeps a removed model and shows it unavailable until the user chooses; only the default is cleared.
					const workspace = await tx.doc(WorkspaceDoc);
					if (workspace.defaultModel?.provider === profile.id && !available.has(workspace.defaultModel.modelId)) workspace.defaultModel = null;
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
			this.#errors.delete(profile.id);
			models.setProvider(provider);
			await modelsStore?.delete(profile.id).catch(onError);
			await this.#publish();
		});
	}

	/** Deletes a custom provider; the default and the chats that used it move to `replacement`, or the default is cleared. */
	remove(input: ProviderRemoval, ctx: Context) {
		return this.#disconnect(input, true, ctx);
	}

	#disconnect({ provider: id, replacement, expected }: ProviderRemoval, deleteProfile: boolean, ctx: Context) {
		const { harness, models, credentials, modelsStore, logins, onError } = this.#services;
		return this.serialize(async () => {
			if (deleteProfile && !this.#profiles.has(id)) throw new Error(`Unknown custom provider ${id}.`);
			if (replacement) {
				if (!expected) usageChanged();
				if (replacement.provider === id) invalid("Choose a model from another provider.");
				const available = await models.getAvailable(replacement.provider);
				if (!available.some((model) => model.id === replacement.modelId)) invalid("The replacement model is unavailable.");
			}
			const previous = await credentials.read(id);
			let loggingOut = false;
			try {
				await harness.commit(async (tx) => {
					const workspace = await tx.doc(WorkspaceDoc);
					const defaultId = workspace.defaultModel?.provider === id ? workspace.defaultModel.modelId : null;
					if (expected) {
						// Chat creation and version forks can race the dialog. Check the exact set in this commit.
						const remaining = new Map(expected.chats.map((chat) => [chat.id, chat.modelId]));
						if (expected.defaultModel !== defaultId || remaining.size !== expected.chats.length) usageChanged();
						for (const chat of workspace.chats) {
							const { model } = await tx.doc(AgentDoc, chat.id as ConversationId);
							if (model?.provider !== id) continue;
							if (remaining.get(chat.id) !== model.modelId) usageChanged();
							remaining.delete(chat.id);
						}
						if (remaining.size) usageChanged();
						if (replacement) {
							for (const chat of expected.chats) await this.configureChat(tx, chat.id as ConversationId, { model: replacement });
						}
					}
					if (defaultId !== null) {
						workspace.defaultModel = replacement ?? null;
						if (replacement) workspace.defaultThinkingLevel = this.configuration({ model: replacement }, workspace.defaultThinkingLevel).thinkingLevel;
					}
					if (deleteProfile) {
						const doc = await tx.doc(ProvidersDoc);
						doc.custom = doc.custom.filter((item) => item.id !== id);
					}
					// Validate every queue before logout. A logout failure aborts the Durable changes;
					// if persistence then fails, restore the credential from the separate store.
					logins.cancelProvider(id);
					loggingOut = true;
					await models.logout(id);
				}, ctx);
			} catch (error) {
				if (loggingOut && previous) await credentials.modify(id, async (current) => current ? undefined : previous);
				throw error;
			}
			if (deleteProfile) {
				this.#profiles.delete(id);
				this.#errors.delete(id);
				models.deleteProvider(id);
				await modelsStore?.delete(id).catch(onError);
			}
			await this.#publish();
		});
	}

	async #publish(): Promise<void> {
		const revision = ++this.#revision;
		const list = await this.#summaries();
		// A slower, older read must not replace a newer one.
		if (revision === this.#revision) this.#published.set({ list });
	}

	async #summaries(): Promise<ProviderSummary[]> {
		const { models } = this.#services;
		return Promise.all(models.getProviders().map(async (provider) => {
			const auth = await models.checkAuth(provider.id).catch(() => undefined);
			const profile = this.#profiles.get(provider.id);
			const { apiKey, oauth } = provider.auth;
			// A signed-in account may be entitled to only part of the catalog (GitHub Copilot).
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
				discoveryError: this.#errors.get(provider.id) ?? null,
			};
		}));
	}

	/** Discovers a built-in provider's models; custom providers manage their model list explicitly. */
	#discover(id: string, force = true): Promise<void> {
		const { models } = this.#services;
		return this.#lines.run(id, async () => {
			if (!models.getProvider(id)) throw new Error(`Unknown provider ${id}.`);
			if (this.#profiles.has(id)) {
				await this.#publish();
				return;
			}
			this.#refreshing.add(id);
			void this.#publish();
			try {
				const result = await models.refresh({ providers: [id], force });
				const error = result.errors.get(id);
				if (error) this.#errors.set(id, safeDiscoveryError(error));
				else this.#errors.delete(id);
			} finally {
				this.#refreshing.delete(id);
				await this.#publish();
			}
		});
	}
}
