import { shallowRef } from "vue";
import type { ProviderProfile, ProviderRemoval, ProviderSummary, ProviderUsage } from "../contracts/chat.ts";
import { t } from "./i18n/index.ts";
import { configuredProviders } from "./models.ts";
import { Field } from "./provider-models.tsx";

function inUse(usage: ProviderUsage) {
	return usage.defaultModel !== null || usage.chats.length > 0;
}

/** Match saved IDs, not editor rows: removing and re-adding the same model preserves references. */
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

function affected(usage: ProviderUsage, ids: Set<string>): ProviderUsage {
	return {
		defaultModel: usage.defaultModel !== null && ids.has(usage.defaultModel) ? usage.defaultModel : null,
		chats: usage.chats.filter((chat) => ids.has(chat.modelId)),
	};
}

export function editImpact(usage: ProviderUsage, changes: ReturnType<typeof changedModels>) {
	const all = affected(usage, new Set([...changes.removed, ...changes.changed]));
	if (!inUse(all)) return;
	const lost = affected(all, changes.removed);
	const updated = affected(all, changes.changed);
	const names = (part: ProviderUsage) => [...new Set([part.defaultModel, ...part.chats.map((chat) => chat.modelId)])].filter(Boolean).join(", ");
	return () => <>
		{usageDetails(all)}
		{inUse(lost) && <><strong>{t("settings.removedModels", names(lost))}</strong>{keepHistory(lost)}</>}
		{inUse(updated) && <div>{t("settings.changedModels", names(updated))}</div>}
	</>;
}

function usageDetails(usage: ProviderUsage) {
	const groups = new Map<number, { title: string; models: Set<string>; versions: number }>();
	for (const chat of usage.chats) {
		const group = groups.get(chat.group) ?? { title: chat.title, models: new Set<string>(), versions: 0 };
		group.models.add(chat.modelId);
		group.versions++;
		groups.set(chat.group, group);
	}
	return <div class="provider-usage">
		<strong>{t(inUse(usage) ? "settings.inUse" : "settings.notInUse")}</strong>
		<div>{usage.defaultModel === null ? t("settings.defaultUnaffected") : t("settings.usedDefault", usage.defaultModel)}</div>
		<div>{t("settings.usedChats", groups.size, usage.chats.length)}</div>
		{groups.size > 0 && <ul>{[...groups.values()].map((group) => <li>{group.title || t("chat.untitled")} · {t("settings.usedVersions", group.versions)} · {[...group.models].join(", ")}</li>)}</ul>}
	</div>;
}

function keepHistory(usage: ProviderUsage) {
	return <div role="status">
		{usage.defaultModel !== null && <div>{t("settings.clearDefault")}</div>}
		{usage.chats.length > 0 && <div>{t("settings.keepHistory")}</div>}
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
			const choice = options[selected.value];
			return <>
				{usageDetails(usage.value)}
				{inUse(usage.value) && (options.length ? <Field label={t("settings.replacement")}>
					<select class="input" id="provider-replacement" disabled={pending} value={String(selected.value)}
						onChange={(event) => { selected.value = Number((event.target as HTMLSelectElement).value); }}>
						<option value="-1">{t("settings.noMigration")}</option>
						{options.map((option, index) => <option value={String(index)} data-provider={option.ref.provider}>{option.label}</option>)}
					</select>
				</Field> : <div>{t("settings.noReplacement")}</div>)}
				{choice ? <div role="status">{t(usage.value.chats.length ? "settings.migrateChats" : "settings.migrateDefault", choice.label)}</div> : keepHistory(usage.value)}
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
