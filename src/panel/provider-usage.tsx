import { shallowRef } from "vue";
import type { ProviderProfile, ProviderRemoval, ProviderSummary, ProviderUsage } from "../contracts/chat.ts";
import { t } from "./i18n/index.ts";
import { configuredProviders } from "./models.ts";
import { Field } from "./provider-models.tsx";

function inUse(usage: ProviderUsage) {
	return usage.defaultModel !== null || usage.chats.length > 0;
}

export function changedModels(provider: ProviderSummary, draft: ProviderProfile) {
	const next = new Map(draft.models.map((model) => [model.id, model]));
	const changed = new Set<string>();
	const removed = new Set<string>();
	for (const model of provider.models) {
		const after = next.get(model.id);
		if (!after) removed.add(model.id);
		else if (provider.api !== draft.api || provider.baseUrl !== draft.baseUrl || model.name !== after.name
			|| model.vision !== after.vision || model.contextWindow !== after.contextWindow || model.maxTokens !== after.maxTokens
			|| model.thinkingLevels.join() !== after.thinkingLevels.join()) changed.add(model.id);
	}
	return { changed, removed };
}

export function editImpact(usage: ProviderUsage, { changed, removed }: ReturnType<typeof changedModels>) {
	const touched = (id: string) => changed.has(id) || removed.has(id);
	const affected: ProviderUsage = {
		defaultModel: usage.defaultModel !== null && touched(usage.defaultModel) ? usage.defaultModel : null,
		chats: usage.chats.filter((chat) => touched(chat.modelId)),
	};
	if (!inUse(affected)) return;
	const lost = [...removed].filter((id) => id === affected.defaultModel || affected.chats.some((chat) => chat.modelId === id));
	return () => <>
		{usageDetails(affected)}
		{lost.length > 0 && <div>{t("settings.removedModels", lost.join(", "))}</div>}
	</>;
}

function usageDetails(usage: ProviderUsage) {
	const groups = new Map<number, { title: string; models: Set<string> }>();
	for (const chat of usage.chats) {
		const group = groups.get(chat.group) ?? { title: chat.title, models: new Set<string>() };
		group.models.add(chat.modelId);
		groups.set(chat.group, group);
	}
	return <div class="provider-usage">
		<strong>{t("settings.inUse")}</strong>
		<ul>
			{usage.defaultModel !== null && <li>{t("settings.defaultModel")} · {usage.defaultModel}</li>}
			{[...groups.values()].map((group) => <li>{group.title || t("chat.untitled")} · {[...group.models].join(", ")}</li>)}
		</ul>
	</div>;
}

export function removalOptions(provider: string, providers: readonly ProviderSummary[], load: () => Promise<ProviderUsage>) {
	const usage = shallowRef<ProviderUsage>();
	const failed = shallowRef(false);
	const options = configuredProviders(providers).filter((item) => item.id !== provider).flatMap((item) =>
		item.models.map((model) => ({ label: `${item.name} / ${model.name && model.name !== model.id ? `${model.name} (${model.id})` : model.id}`, ref: { provider: item.id, modelId: model.id } })));
	const selected = shallowRef(-1);
	void load().then((result) => { usage.value = result; }, () => { failed.value = true; });
	return {
		disabled: () => !usage.value,
		content: (pending: boolean) => {
			if (failed.value) return <div class="confirm-error" role="alert">{t("settings.usageFailed")}</div>;
			if (!usage.value) return <div role="status">{t("settings.usageLoading")}</div>;
			if (!inUse(usage.value)) return null;
			return <>
				{usageDetails(usage.value)}
				{options.length > 0 && <Field label={t("settings.replacement")}>
					<select class="input" id="provider-replacement" disabled={pending} value={String(selected.value)}
						onChange={(event) => { selected.value = Number((event.target as HTMLSelectElement).value); }}>
						<option value="-1">{t("settings.noMigration")}</option>
						{options.map((option, index) => <option value={String(index)} data-provider={option.ref.provider}>{option.label}</option>)}
					</select>
				</Field>}
			</>;
		},
		input(): ProviderRemoval {
			if (!usage.value) throw new Error(t("settings.usageFailed"));
			const { defaultModel, chats } = usage.value;
			const expected = { defaultModel, chats: chats.map(({ id, modelId }) => ({ id, modelId })) };
			const replacement = options[selected.value]?.ref;
			return { provider, expected, ...(replacement ? { replacement } : {}) };
		},
	};
}
