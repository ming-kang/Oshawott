import { computed, defineComponent, ref, shallowRef, watch, type PropType } from "vue";
import { THINKING_LEVELS, type ModelConfig, type ProviderSummary } from "../contracts/providers.ts";
import { type BuiltinCandidate, type BuiltinFieldChange, computeBuiltinChanges, matchBuiltinModels } from "./builtin-match.ts";
import { Icon } from "./components.tsx";
import { t } from "./i18n/index.ts";

const FIELD_LABELS = {
	name: "settings.modelName", contextWindow: "settings.contextWindow", maxTokens: "settings.maxTokens", vision: "settings.visionCapable", thinkingLevels: "settings.supportedThinking",
} as const;

export const Field = defineComponent({
	props: { label: { type: String, required: true } },
	setup(props, { slots }) {
		return () => <label class="provider-field"><span>{props.label}</span>{slots.default?.()}</label>;
	},
});

const BuiltinDataPanel = defineComponent({
	props: {
		model: { type: Object as PropType<ModelConfig>, required: true },
		providers: { type: Array as PropType<readonly ProviderSummary[]>, required: true },
		onClose: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const query = shallowRef(props.model.id.trim());
		const firstControl = shallowRef<HTMLElement>();
		watch(firstControl, (control) => {
			control?.closest(".model-builtin-panel")?.scrollIntoView({ block: "nearest" });
			control?.focus({ preventScroll: true });
		}, { flush: "post" });
		const preview = ref<{ source: string; changes: BuiltinFieldChange[] }>();
		const candidates = computed(() => matchBuiltinModels(props.providers, query.value));
		const selected = computed(() => preview.value?.changes.filter((change) => change.checked) ?? []);
		const choose = (candidate: BuiltinCandidate) => {
			const changes = computeBuiltinChanges(props.model, candidate.model, {
				formatBoolean: (value) => t(value ? "settings.builtinBool.true" : "settings.builtinBool.false"),
				formatThinkingLevel: (level) => t(`thinking.level.${level}`), unsetLabel: t("settings.builtinUnset"),
			});
			preview.value = { source: `${candidate.providerId} / ${candidate.model.id}`, changes };
		};
		const apply = () => {
			for (const change of selected.value) change.apply(props.model);
			props.onClose();
		};
		return () => (
			<div class="model-builtin-panel">
				<div class="provider-fetch-head">
					{preview.value ? <>
						<button class="icon-btn small" type="button" ref={firstControl} title={t("back")}
							aria-label={t("back")} onClick={() => { preview.value = undefined; }}><Icon name="back" /></button>
						<span class="builtin-ref-label">{preview.value.source}</span>
					</> : <input class="input builtin-search" type="search" autocomplete="off" spellcheck="false" placeholder={t("model.search")}
						aria-label={t("model.search")} value={query.value} ref={firstControl} onInput={(event) => { query.value = (event.target as HTMLInputElement).value; }} />}
					<button class="icon-btn small" type="button" title={t("cancel")} aria-label={t("cancel")} onClick={props.onClose}><Icon name="x" size={14} /></button>
				</div>
				{!preview.value ? (
					<div class="builtin-candidate-list">
						{candidates.value.length ? candidates.value.map((candidate) => (
							<button class="builtin-candidate-row" type="button" data-provider={candidate.providerId} data-model={candidate.model.id} onClick={() => choose(candidate)}>{candidate.providerId} / {candidate.model.id}</button>
						)) : <div class="list-empty" role="status">{t("model.none")}</div>}
					</div>
				) : !preview.value.changes.length ? <div class="list-empty" role="status">{t("settings.builtinAlreadySet")}</div> : <>
					<div class="builtin-diff-list">
						{preview.value.changes.map((change) => (
							<label class="builtin-diff-row" data-field={change.field}>
								<input type="checkbox" checked={change.checked}
									onChange={(event) => { change.checked = (event.target as HTMLInputElement).checked; }} />
								<span class="builtin-diff-info"><span class="builtin-diff-field">{t(FIELD_LABELS[change.field])}</span>
									<span class="builtin-diff-values">{change.currentText} → {change.referenceText}</span></span>
							</label>
						))}
					</div>
					<button class="btn primary small builtin-apply" type="button" disabled={!selected.value.length} onClick={apply}>{t("settings.builtinApply")}</button>
				</>}
			</div>
		);
	},
});

export const ModelEditor = defineComponent({
	props: {
		model: { type: Object as PropType<ModelConfig>, required: true },
		providers: { type: Array as PropType<readonly ProviderSummary[]>, required: true },
		remove: { type: Function as PropType<() => void>, required: true },
		invalid: Boolean,
	},
	setup(props) {
		const expanded = shallowRef(!props.model.id);
		const builtinOpen = shallowRef(false);
		const builtinButton = shallowRef<HTMLButtonElement>();
		const title = computed(() => props.model.name.trim() || props.model.id.trim() || t("settings.newModel"));
		return () => (
			<details class="model-editor" open={expanded.value} data-model={props.model.id} onToggle={(event) => { expanded.value = (event.target as HTMLDetailsElement).open; }}>
				<summary>
					<Icon name="chevron" size={14} />
					<strong class="model-editor-title">{title.value}</strong>
				</summary>
				<div class="model-editor-grid">
					<Field label={t("settings.modelId")}><input class="input" value={props.model.id} placeholder="model-id" aria-label={t("settings.modelId")} aria-invalid={props.invalid}
						onInput={(event) => { props.model.id = (event.target as HTMLInputElement).value; }} /></Field>
					<Field label={t("settings.modelName")}><input class="input" value={props.model.name} placeholder={props.model.id || "Model"} aria-label={t("settings.modelName")}
						onInput={(event) => { props.model.name = (event.target as HTMLInputElement).value; }} /></Field>
					<Field label={t("settings.contextWindow")}><input class="input" type="number" min={1} step={1} value={props.model.contextWindow} aria-label={t("settings.contextWindow")}
						onInput={(event) => { props.model.contextWindow = Number((event.target as HTMLInputElement).value); }} /></Field>
					<Field label={t("settings.maxTokens")}><input class="input" type="number" min={1} step={1} value={props.model.maxTokens} aria-label={t("settings.maxTokens")}
						onInput={(event) => { props.model.maxTokens = Number((event.target as HTMLInputElement).value); }} /></Field>
					<label class="vision-check"><input type="checkbox" checked={props.model.vision} onChange={(event) => { props.model.vision = (event.target as HTMLInputElement).checked; }} />{t("settings.visionCapable")}</label>
					<div class="model-thinking"><span>{t("settings.supportedThinking")}</span><div class="thinking-checks">
						{THINKING_LEVELS.map((level) => <label><input type="checkbox" checked={props.model.thinkingLevels.includes(level)} onChange={(event) => {
							const checked = (event.target as HTMLInputElement).checked;
							props.model.thinkingLevels = checked ? THINKING_LEVELS.filter((item) => item === level || props.model.thinkingLevels.includes(item))
								: props.model.thinkingLevels.filter((item) => item !== level);
						}} />{t(`thinking.level.${level}`)}</label>)}
					</div></div>
					<div class="model-editor-actions">
						<button class="btn small model-use-builtin" type="button" ref={builtinButton} aria-expanded={builtinOpen.value} onClick={() => { builtinOpen.value = !builtinOpen.value; }}>{t("settings.useBuiltinData")}</button>
						<button class="btn danger small" type="button" onClick={props.remove}>{t("settings.removeModel")}</button>
					</div>
					{builtinOpen.value && <BuiltinDataPanel model={props.model} providers={props.providers} onClose={() => { builtinOpen.value = false; builtinButton.value?.focus(); }} />}
				</div>
			</details>
		);
	},
});
