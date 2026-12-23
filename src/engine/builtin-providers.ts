import { builtinProviders, getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
import type { Provider } from "@earendil-works/pi-ai";
import { isHttpUrl } from "../lib/urls.ts";
import type { OAuthSetups } from "./oauth.ts";
import { withRemoteCatalog } from "./remote-catalog.ts";

/** The Pi-AI sign-ins that need no loopback callback server. */
export const BROWSER_OAUTH: OAuthSetups = {
	anthropic: { select: "copy_code" },
	"openai-codex": { select: "device_code" },
	"github-copilot": { text: "" },
	"kimi-coding": {},
	meta: {},
	xai: {},
};

/** A browser WebSocket cannot carry the providers' authorization headers. */
function overSse(provider: Provider): Provider {
	const { stream, streamSimple } = provider;
	return {
		...provider,
		stream: (model, context, options) => stream(model, context, { ...options, transport: "sse" } as typeof options),
		streamSimple: (model, context, options) => streamSimple(model, context, { ...options, transport: "sse" }),
	};
}

export function browserBuiltinProviders(): Provider[] {
	return builtinProviders().flatMap((provider) => {
		if (!provider.baseUrl || provider.baseUrl.includes("{") || provider.id === "amazon-bedrock" || !isHttpUrl(provider.baseUrl)) return [];
		if (provider.getModels().some((model) => model.api === "bedrock-converse-stream")) return [];
		const { apiKey } = provider.auth;
		const oauth = BROWSER_OAUTH[provider.id] ? provider.auth.oauth : undefined;
		if (!apiKey && !oauth) return [];
		const browser = { ...provider, auth: { ...(apiKey ? { apiKey } : {}), ...(oauth ? { oauth } : {}) } };
		return [oauth ? overSse(browser) : browser];
	});
}

export function updatingBuiltinProviders(): Provider[] {
	const bundledAt = getBuiltinModelDataGeneratedAt() ?? 0;
	return browserBuiltinProviders().map((provider) => withRemoteCatalog(provider, {
		bundledAt, personalize: provider.id === "openrouter" ? personalizeOpenRouterCatalog : undefined,
	}));
}
