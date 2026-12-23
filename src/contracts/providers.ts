import type { ModelRef as DurableModelRef } from "@earendil-works/pi-durable";
import { arr, bool, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { EngineHost } from "./hosts.ts";

export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 16_384;

export const ModelRef = obj({ provider: str(), modelId: str() });
export type ModelRef = DurableModelRef;

export const ModelApi = oneOf("openai-responses", "anthropic-messages", "openai-completions");
export type ModelApi = Static<typeof ModelApi>;
export const ThinkingLevel = oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max");
export type ThinkingLevel = Static<typeof ThinkingLevel>;
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export const ModelConfig = obj({
	id: str({ min: 1, max: 500 }),
	name: str({ min: 1, max: 500 }),
	contextWindow: int({ min: 1 }),
	maxTokens: int({ min: 1 }),
	vision: bool(),
	thinkingLevels: arr(ThinkingLevel, { max: THINKING_LEVELS.length }),
});
export type ModelConfig = Static<typeof ModelConfig>;

/** API keys never belong to this document or the Panel state. */
export const ProviderProfile = obj({
	id: str({ min: 1, max: 100 }),
	name: str({ min: 1, max: 100 }),
	baseUrl: str({ min: 1, max: 2048 }),
	api: ModelApi,
	models: arr(ModelConfig, { max: 512 }),
});
export type ProviderProfile = Static<typeof ProviderProfile>;

export const ModelSummary = obj({
	id: str(), name: str(), vision: bool(), contextWindow: int(), maxTokens: int(), thinkingLevels: arr(ThinkingLevel),
});
export type ModelSummary = Static<typeof ModelSummary>;

export const ProbeModelsResult = obj({
	models: arr(ModelConfig),
	truncated: bool(),
});
export type ProbeModelsResult = Static<typeof ProbeModelsResult>;

export const ProviderSummary = obj({
	id: str(),
	name: str(),
	kind: oneOf("builtin", "custom"),
	baseUrl: str(),
	api: union([ModelApi, nul()]),
	configured: bool(),
	auth: union([oneOf("api_key", "oauth"), nul()]),
	/** Whether the provider accepts an API key, not whether it has one. */
	apiKey: bool(),
	oauth: union([obj({ label: str() }), nul()]),
	models: arr(ModelSummary),
	refreshing: bool(),
	discoveryFailed: bool(),
});
export type ProviderSummary = Static<typeof ProviderSummary>;

const LoginPrompt = obj({
	id: str(),
	kind: oneOf("text", "secret", "code", "select"),
	message: str(),
	placeholder: str(),
	options: arr(obj({ id: str(), label: str() })),
});
type LoginPrompt = Static<typeof LoginPrompt>;

export const LoginError = oneOf("timeout", "denied", "expired", "mismatch", "missing_code", "network", "http", "unknown");
export type LoginError = Static<typeof LoginError>;

/** Never carries a token, a verifier or a provider response. */
export const LoginView = obj({
	id: str(),
	provider: str(),
	status: oneOf("pending", "done", "failed", "cancelled"),
	url: union([str(), nul()]),
	userCode: union([str(), nul()]),
	expiresAt: union([num(), nul()]),
	progress: union([str(), nul()]),
	prompt: union([LoginPrompt, nul()]),
	error: union([LoginError, nul()]),
	httpStatus: union([int(), nul()]),
});
export type LoginView = Static<typeof LoginView>;

export const ChatConfiguration = obj({ model: ModelRef, thinkingLevel: opt(ThinkingLevel) });
export type ChatConfiguration = Static<typeof ChatConfiguration>;

export const ProviderUsage = obj({
	defaultModel: union([str(), nul()]),
	chats: arr(obj({ id: int(), title: str(), versions: arr(obj({ id: int(), modelId: str() })) })),
});
export type ProviderUsage = Static<typeof ProviderUsage>;

/** Refused when the usage is no longer `expected`; without `replacement` the default is cleared. */
const ProviderRemoval = obj({
	provider: str(), replacement: opt(ModelRef),
	expected: obj({ defaultModel: union([str(), nul()]), versions: arr(obj({ id: int(), modelId: str() })) }),
});
export type ProviderRemoval = Static<typeof ProviderRemoval>;

export const Providers = remote("oshawott.providers", {
	version: 2,
	params: {},
	hostAddress: () => EngineHost(),
	state: { providers: arr(ProviderSummary), logins: arr(LoginView) },
	methods: {
		setApiKey: method(obj({ provider: str(), key: str({ min: 1 }) })),
		removeCredential: method(ProviderRemoval),
		/** Returns the sign-in already pending for this provider, if any. */
		startLogin: method(obj({ provider: str() }), str()),
		answerLogin: method(obj({ id: str(), promptId: str(), value: str({ max: 8192 }) })),
		cancelLogin: method(obj({ id: str() })),
		dismissLogin: method(obj({ id: str() })),
		saveProvider: method(obj({ profile: ProviderProfile, key: opt(str({ min: 1 })) })),
		deleteProvider: method(ProviderRemoval),
		providerUsage: method(obj({ provider: str() }), ProviderUsage),
		/** A failure does not reject: it keeps the current models and sets `discoveryFailed`. */
		refreshProvider: method(obj({ provider: str() })),
		refreshCatalogs: method(),
		probeModels: method(
			obj({ provider: opt(str()), baseUrl: str({ min: 1, max: 2048 }), api: ModelApi, key: opt(str({ min: 1 })) }),
			ProbeModelsResult,
		),
	},
});
