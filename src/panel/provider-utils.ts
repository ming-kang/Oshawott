import { shallowRef, watchEffect } from "vue";
import type { PanelController } from "./controller.ts";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS } from "../contracts/chat.ts";
import type { ModelApi, ModelConfig, ProviderSummary } from "../contracts/chat.ts";
import { compactTokens } from "./models.ts";
import { t } from "./i18n/index.ts";

// A save, sign-in or retry may finish before the workspace publishes its catalog.
export function useFirstConnection(controller: PanelController) {
	const { store, overlays } = controller;
	const sheet = overlays.current.value!;
	const original = store.connected.value;
	const first = !store.hasModels.value;
	const waiting = shallowRef<{ id: string; previous?: ProviderSummary }>();
	watchEffect(() => {
		const request = waiting.value;
		if (!request || sheet.guard?.saving()) return;
		const provider = store.connected.value.find((item) => item.id === request.id);
		if (!provider || original.includes(provider) || provider === request.previous || provider.refreshing) return;
		waiting.value = undefined;
		if (overlays.current.value?.key !== sheet.key || overlays.confirmation.value || sheet.guard?.dirty()) return;
		if (!provider.models.length || provider.discoveryError) {
			if (!request.previous) controller.openSettings();
			return;
		}
		overlays.close(false);
		controller.composer.focus();
	});
	return {
		first,
		saved(id: string) { if (first) waiting.value = { id }; },
		refreshed(previous: ProviderSummary) { if (first) waiting.value = { id: previous.id, previous }; },
	};
}

export function providerNotice(provider: ProviderSummary) {
	if (provider.refreshing) return t("settings.discovering");
	const error = provider.discoveryError;
	if (error) {
		const status = /^Model discovery failed with HTTP (\d{3})/.exec(error);
		if (status) return t("settings.discoveryHttp", status[1]!);
		if (error.startsWith("Model discovery could not reach")) return t("settings.discoveryNetwork");
		if (error === "The provider returned an invalid model list.") return t("settings.discoveryInvalid");
		if (error === "The model discovery response is too large.") return t("settings.discoveryTooLarge");
		if (error.startsWith("Model discovery failed.")) return t("settings.discoveryFailed");
		return error;
	}
	if (provider.configured && !provider.models.length) return t(provider.kind === "custom" ? "settings.noModels" : "settings.emptyCatalog");
	return "";
}

const WELL_KNOWN = ["anthropic", "openai", "google", "openrouter", "deepseek", "xai", "github-copilot", "openai-codex", "mistral", "groq"];
export const providerRank = (provider: ProviderSummary) => {
	const at = WELL_KNOWN.indexOf(provider.id);
	return at < 0 ? WELL_KNOWN.length : at;
};
export const defaultModel = (): ModelConfig => ({
	id: "", name: "", contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: DEFAULT_MAX_TOKENS, vision: false, thinkingLevels: ["off"],
});
const REQUEST_PATHS: Readonly<Record<ModelApi, string>> = {
	"anthropic-messages": "/v1/messages", "openai-responses": "/responses", "openai-completions": "/chat/completions",
};
export const baseUrlPlaceholder = (api: ModelApi) => api === "anthropic-messages" ? "https://api.example.com" : "https://api.example.com/v1";
export function validEndpointUrl(value: string): string | undefined {
	try {
		const url = new URL(value.trim());
		if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
		if (url.username || url.password || url.search || url.hash) return undefined;
		return url.href.replace(/\/+$/, "");
	} catch { return undefined; }
}
export function connectionNote(api: ModelApi, rawUrl: string): { text: string; warning: boolean } | undefined {
	const base = validEndpointUrl(rawUrl);
	if (!base) return undefined;
	const target = `${base}${REQUEST_PATHS[api]}`;
	const doubled = api === "anthropic-messages" && /\/v1$/i.test(base);
	return { text: t(doubled ? "settings.endpointDoubleV1" : "settings.endpointHint", target), warning: doubled };
}
export function modelCapabilitiesText(model: Pick<ModelConfig, "contextWindow" | "maxTokens" | "vision" | "thinkingLevels">, includeMaxTokens = false) {
	const hasThinking = model.thinkingLevels.some((level) => level !== "off");
	return [compactTokens(model.contextWindow), includeMaxTokens ? `${compactTokens(model.maxTokens)} out` : "", model.vision ? t("settings.vision") : "", hasThinking ? t("settings.thinking") : ""]
		.filter(Boolean).join(" · ");
}
