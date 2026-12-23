import { computed, defineComponent, nextTick, reactive, shallowRef, watch, type PropType } from "vue";
import type { ModelApi, ModelConfig, ProviderProfile, ProviderUsage } from "../contracts/chat.ts";
import { PROVIDER_USAGE_CHANGED } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT, PluginError } from "../lib/chord.ts";
import { Icon, Segmented } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { LoginCard } from "./login-card.tsx";
import { Field, ModelEditor } from "./provider-models.tsx";
import { changedModels, editImpact, removalOptions } from "./provider-usage.tsx";
import { baseUrlPlaceholder, defaultModel, endpointUrl, providerNotice, providerRank, useFirstConnection } from "./provider-utils.ts";
import { errorMessage, toast, toastError, useAction, useCombobox } from "./ui.ts";

type ProviderKind = "builtin" | "custom";
type FetchState = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "results"; models: ModelConfig[]; truncated: boolean };
const context = BACKGROUND_CONTEXT;

export const ProviderEditorSheet = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true }, provider: String },
	setup(props) {
		const { controller } = props;
		const id = props.provider ?? `custom-${crypto.randomUUID()}`;
		const existing = props.provider ? controller.store.providers.value.find((provider) => provider.id === props.provider) : undefined;
		const kind = shallowRef<ProviderKind>(existing?.kind ?? "builtin");
		const composing = shallowRef(false);
		const kindLocked = shallowRef(props.provider !== undefined);
		const pendingLogin = props.provider ? undefined : controller.store.logins.value.find((login) => login.status === "pending");
		const builtinId = shallowRef(existing?.kind === "builtin" ? existing.id : pendingLogin?.provider ?? "");
		const saving = useAction();
		const refreshing = useAction();
		const fetching = useAction();
		const busy = computed(() => saving.pending.value || refreshing.pending.value || fetching.pending.value);
		const key = shallowRef("");
		const search = shallowRef("");
		const searchInput = shallowRef<HTMLInputElement>();
		const keyInput = shallowRef<HTMLInputElement>();
		const fetchState = shallowRef<FetchState>({ kind: "idle" });
		const fetchChecked = shallowRef<ReadonlySet<string>>(new Set());
		const fetchSearch = shallowRef("");
		const checked = shallowRef<"save" | "fetch">();
		watch([kind, builtinId], () => { checked.value = undefined; });
		const sheet = shallowRef<HTMLElement>();
		const refuse = (reason: "save" | "fetch", message?: string) => {
			checked.value = reason;
			if (message) toast(message, "error");
			void nextTick(() => {
				const field = sheet.value?.querySelector<HTMLElement>('[aria-invalid="true"], input[type=number]:invalid');
				field?.closest("details")?.setAttribute("open", "");
				field?.focus();
			});
		};
		const initial = (): ProviderProfile => ({
			id, name: existing?.name ?? "", baseUrl: existing?.baseUrl ?? "", api: existing?.api ?? "openai-responses",
			models: existing?.models.map((model) => ({ ...model, thinkingLevels: [...model.thinkingLevels] })) ?? [],
		});
		const draft = reactive(initial());
		let baseline = JSON.stringify(draft);
		const dirty = () => !!key.value || JSON.stringify(draft) !== baseline;
		const release = controller.overlays.protectSheet(dirty, () => saving.pending.value);
		const connection = useFirstConnection(controller);
		const finish = (saved?: string) => {
			key.value = "";
			baseline = JSON.stringify(draft);
			if (saved && connection.first) connection.saved(saved);
			else if (release()) controller.openSettings();
		};
		const readUsage = async (provider: string, expected?: ProviderUsage) => {
			let result: ProviderUsage;
			try { result = await controller.requireWorkspace().providerUsage({ provider }, context); }
			catch { throw new Error(t("settings.usageFailed")); }
			if (expected && JSON.stringify(result) !== JSON.stringify(expected)) throw new Error(t("settings.usageChanged"));
			return result;
		};
		const modelKeys = new WeakMap<object, string>();
		const modelKey = (model: ModelConfig) => {
			let key = modelKeys.get(model);
			if (!key) { key = crypto.randomUUID(); modelKeys.set(model, key); }
			return key;
		};
		const summary = (providerId = id) => controller.store.providers.value.find((provider) => provider.id === providerId);
		const currentSummary = computed(() => kind.value === "builtin" ? summary(builtinId.value) : summary());
		const notice = computed(() => currentSummary.value && providerNotice(currentSummary.value));
		const signedIn = () => {
			kindLocked.value = true;
			if (!dirty()) connection.saved(builtinId.value);
		};
		const loginSession = computed(() => currentSummary.value && controller.store.logins.value.find((login) => login.provider === currentSummary.value!.id));
		const offered = computed(() => {
			const pinned = kindLocked.value || loginSession.value !== undefined;
			return controller.store.providers.value.filter((provider) => provider.kind === "builtin" && (pinned ? provider.id === builtinId.value : !provider.configured));
		});
		const chosen = computed(() => offered.value.find((provider) => provider.id === builtinId.value));
		const pickerProviders = computed(() => offered.value
			.filter((provider) => !search.value.trim() || `${provider.name} ${provider.id}`.toLowerCase().includes(search.value.trim().toLowerCase()))
			.sort((a, b) => providerRank(a) - providerRank(b) || a.name.localeCompare(b.name)));
		watch(chosen, (value) => { if (!value) builtinId.value = ""; });
		const keyFieldHidden = computed(() => kind.value === "builtin" && (!currentSummary.value || currentSummary.value.apiKey === false));
		const keyMissing = computed(() => !key.value.trim() && !currentSummary.value?.configured);
		const endpointInvalid = computed(() => !!checked.value && !endpointUrl(draft.api, draft.baseUrl));
		const filteredFetch = computed(() => {
			if (fetchState.value.kind !== "results") return [];
			const existing = new Set(draft.models.map((model) => model.id.trim()).filter(Boolean));
			const query = fetchSearch.value.trim().toLowerCase();
			return fetchState.value.models.filter((model) => !query || model.id.toLowerCase().includes(query) || model.name.toLowerCase().includes(query))
				.map((model) => ({ model, added: existing.has(model.id) }));
		});
		const selectableFetch = computed(() => filteredFetch.value.filter((row) => !row.added));
		const allFetchSelected = computed(() => selectableFetch.value.length > 0 && selectableFetch.value.every((row) => fetchChecked.value.has(row.model.id)));

		const pick = async (providerId: string) => {
			if (busy.value) return;
			builtinId.value = providerId;
			key.value = "";
			search.value = "";
			await nextTick();
			(keyFieldHidden.value ? document.querySelector<HTMLElement>("#provider-login button") : keyInput.value)?.focus({ preventScroll: true });
		};
		const { list, active: activeOption, navigate } = useCombobox(pickerProviders, (provider) => void pick(provider.id));
		const closeFetch = () => {
			fetchState.value = { kind: "idle" };
			fetchChecked.value = new Set();
			fetchSearch.value = "";
		};
		const changeKind = (value: ProviderKind) => {
			if (value === kind.value || kindLocked.value || busy.value) return;
			void controller.overlays.leave(dirty(), () => {
				key.value = "";
				Object.assign(draft, initial());
				closeFetch();
				kind.value = value;
			});
		};
		const importSelected = () => {
			if (fetchState.value.kind !== "results" || !fetchChecked.value.size) return;
			const existing = new Set(draft.models.map((model) => model.id.trim()).filter(Boolean));
			for (const model of fetchState.value.models) {
				if (!fetchChecked.value.has(model.id) || existing.has(model.id)) continue;
				existing.add(model.id);
				draft.models.push({ ...model, thinkingLevels: [...model.thinkingLevels] });
			}
			closeFetch();
		};
		const probeCustomModels = async () => {
			if (busy.value || fetchState.value.kind === "loading") return;
			const baseUrl = endpointUrl(draft.api, draft.baseUrl);
			if (!baseUrl) return refuse("fetch", draft.baseUrl.trim() ? t("settings.endpointInvalid") : undefined);
			checked.value = undefined;
			await fetching.run(async () => {
				fetchState.value = { kind: "loading" };
				fetchChecked.value = new Set();
				fetchSearch.value = "";
				try {
					const result = await controller.requireWorkspace().probeModels({
						...(summary() ? { provider: id } : {}), baseUrl, api: draft.api, ...(key.value.trim() ? { key: key.value.trim() } : {}),
					}, context);
					fetchState.value = { kind: "results", models: result.models, truncated: result.truncated };
					await nextTick();
					sheet.value?.querySelector("#provider-fetch-panel")?.scrollIntoView({ block: "nearest" });
					sheet.value?.querySelector<HTMLInputElement>("#provider-fetch-search")?.focus({ preventScroll: true });
				} catch (error) {
					if (fetchState.value.kind === "loading") fetchState.value = { kind: "error", message: errorMessage(error) };
					else toastError(error);
				}
			});
		};
		const saveCustom = async (event: Event) => {
			const baseUrl = endpointUrl(draft.api, draft.baseUrl);
			const profile: ProviderProfile = {
				id: draft.id, name: draft.name.trim(), baseUrl: baseUrl ?? "", api: draft.api,
				models: draft.models.map((model) => ({
					id: model.id.trim(), name: model.name.trim() || model.id.trim(), contextWindow: model.contextWindow, maxTokens: model.maxTokens,
					vision: model.vision, thinkingLevels: model.thinkingLevels.length ? [...model.thinkingLevels] : ["off"],
				})),
			};
			if (!profile.name || !draft.baseUrl.trim() || profile.models.some((model) => !model.id)) return refuse("save");
			if (!baseUrl) return refuse("save", t("settings.endpointInvalid"));
			for (const model of profile.models) {
				if (!Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1) return refuse("save", t("problem.context", model.id));
				if (!Number.isSafeInteger(model.maxTokens) || model.maxTokens < 1) return refuse("save", t("problem.output", model.id));
			}
			if (keyMissing.value) return refuse("save");
			checked.value = undefined;
			const input = { profile, ...(key.value.trim() ? { key: key.value.trim() } : {}) };
			const persist = () => controller.requireWorkspace().saveProvider(input, context);
			const saved = () => {
				kindLocked.value = true;
				finish(profile.id);
			};
			const provider = summary();
			const changes = provider && changedModels(provider, profile);
			if (provider && changes && (changes.removed.size || changes.changed.size)) {
				const active = controller.overlays.current.value;
				const trigger = event.currentTarget;
				let reviewed = undefined as ProviderUsage | undefined;
				await saving.run(async () => { reviewed = await readUsage(id); });
				if (!reviewed || active !== controller.overlays.current.value) return;
				const content = editImpact(reviewed, changes);
				if (content) {
					if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
					controller.overlays.confirm(event, {
						subject: t("settings.editUsedModels"), action: t("save"), content,
						run: async () => { await readUsage(id, reviewed); await persist(); }, onSuccess: saved,
					});
					return;
				}
			}
			await saving.run(async () => { await persist(); saved(); });
		};
		const save = async (event: Event) => {
			if (busy.value) return;
			if (kind.value === "custom") return saveCustom(event);
			const provider = currentSummary.value;
			if (!provider) return toast(t("settings.noBuiltinProviders"), "error");
			if (!key.value.trim()) {
				if (provider.configured) controller.openSettings();
				else refuse("save");
				return;
			}
			await saving.run(async () => {
				await controller.requireWorkspace().setApiKey({ provider: provider.id, key: key.value.trim() }, context);
				finish(provider.id);
			});
		};
		const discover = async () => {
			const provider = currentSummary.value;
			if (!provider || busy.value || kind.value !== "builtin") return;
			await refreshing.run(async () => {
				await controller.requireWorkspace().refreshProvider({ provider: provider.id }, context);
				connection.refreshed(provider);
			});
		};
		const remove = (event: MouseEvent) => {
			const provider = currentSummary.value;
			if (!provider || busy.value) return;
			const custom = provider.kind === "custom";
			const signOut = !custom && provider.auth === "oauth";
			const options = removalOptions(provider.id, controller.store.providers.value, () => readUsage(provider.id));
			controller.overlays.confirm(event, {
				subject: signOut ? t("login.signOutTitle", provider.name) : t("deleteTitle", custom ? provider.name : `${provider.name} API Key`),
				action: t(signOut ? "login.signOut" : "delete"), disabled: options.disabled, content: options.content,
				run: async () => {
					const source = controller.requireWorkspace();
					try {
						if (custom) await source.deleteProvider(options.input(), context);
						else await source.removeCredential(options.input(), context);
					} catch (error) {
						if (error instanceof PluginError && error.code === PROVIDER_USAGE_CHANGED) throw new Error(t("settings.usageChanged"));
						throw error;
					}
				},
				onSuccess: () => { if (!signOut) finish(); },
			});
		};
		return () => (
			<section class="sheet" id="provider-editor" role="dialog" aria-modal="true" aria-labelledby="provider-editor-title" data-busy={String(busy.value)} ref={sheet}>
				<div class="panel-head">
					<button class="icon-btn" id="provider-back" type="button" title={t("back")} aria-label={t("back")} onClick={() => controller.openSettings()}><Icon name="back" size={18} /></button>
					<span class="panel-title" id="provider-editor-title">{t(kindLocked.value ? "settings.editProvider" : "settings.addProvider")}</span>
					{!keyFieldHidden.value && <button class="btn primary small" id="provider-save" type="button" disabled={busy.value} onClick={save}>
						{saving.pending.value && <span class="spinner" />}{t("save")}
					</button>}
				</div>
				<div class="sheet-body" inert={saving.pending.value}>
					{!kindLocked.value && <Segmented id="provider-kind" label={t("settings.providerType")} selected={kind.value} disabled={busy.value}
						options={[{ value: "builtin" as ProviderKind, label: t("settings.providerType.builtin"), id: "provider-kind-builtin" }, { value: "custom" as ProviderKind, label: t("settings.providerType.custom"), id: "provider-kind-custom" }]}
						onChoose={changeKind} />}
					<div class="provider-editor-form">
						{kind.value === "builtin" ? (
							chosen.value ? <div class="provider-chosen" id="builtin-provider-chosen" data-provider={chosen.value.id}>
								<span class="provider-chosen-name">{chosen.value.name}</span>
								{!kindLocked.value && (loginSession.value === undefined || loginSession.value.status === "failed") && <button class="btn small" id="builtin-provider-change" type="button" disabled={busy.value}
									onClick={() => void controller.overlays.leave(dirty(), () => {
										builtinId.value = key.value = "";
										void nextTick(() => searchInput.value?.focus({ preventScroll: true }));
									})}>{t("settings.changeProvider")}</button>}
							</div> : (
								<div class="provider-picker">
									{offered.value.length > 0 && <input class="input" id="builtin-provider-search" type="search" autofocus autocomplete="off" spellcheck="false"
										placeholder={t("settings.searchProviders")} aria-label={t("settings.searchProviders")} role="combobox" aria-autocomplete="list"
										aria-expanded="true" aria-controls="builtin-provider-list" aria-activedescendant={pickerProviders.value.length ? `builtin-provider-option-${activeOption.value}` : undefined}
										value={search.value} disabled={busy.value} ref={searchInput}
										onInput={(event) => { search.value = (event.target as HTMLInputElement).value; }}
										onKeydown={navigate} />}
									<div class="menu-list provider-list" id="builtin-provider-list" role="listbox" ref={list} aria-label={t("settings.builtinProvider")}>
										{pickerProviders.value.length ? pickerProviders.value.map((provider, index) => (
											<button class={{ "menu-item provider-option": true, active: activeOption.value === index }} id={`builtin-provider-option-${index}`} type="button" role="option"
												tabindex={-1} aria-selected="false" data-provider={provider.id}
												onPointermove={() => { activeOption.value = index; }} onClick={() => void pick(provider.id)}>
												<span class="menu-item-name">{provider.name}</span>
											</button>
										)) : <div class="list-empty" role="status">{t(search.value ? "settings.noProviderMatch" : "settings.noBuiltinProviders")}</div>}
									</div>
								</div>
							)
						) : (
							<>
								<Field label={t("settings.providerName")}><input class="input" id="provider-name" autocomplete="off" value={draft.name}
									aria-invalid={checked.value === "save" && !draft.name.trim()}
									onInput={(event) => { draft.name = (event.target as HTMLInputElement).value; }} /></Field>
								<Field label={t("settings.providerApi")}><select class="input" id="provider-api" value={draft.api} onChange={(event) => { draft.api = (event.target as HTMLSelectElement).value as ModelApi; }}>
									<option value="openai-responses">OpenAI Responses</option><option value="openai-completions">OpenAI Chat Completions</option><option value="anthropic-messages">Anthropic Messages</option>
								</select></Field>
								<Field label={t("settings.providerEndpoint")}><input class="input" id="provider-base-url" placeholder={baseUrlPlaceholder(draft.api)}
									autocomplete="off" spellcheck="false" value={draft.baseUrl} aria-invalid={endpointInvalid.value} onInput={(event) => { draft.baseUrl = (event.target as HTMLInputElement).value; }} /></Field>
							</>
						)}
						{!keyFieldHidden.value && <Field label="API Key"><input class="input" id="provider-key" type="password" autocomplete="off" spellcheck="false"
							placeholder={currentSummary.value?.configured ? "••••••••" : undefined} value={key.value} ref={keyInput}
							aria-invalid={checked.value === "save" && keyMissing.value}
							onInput={(event) => { key.value = (event.target as HTMLInputElement).value; }}
							onCompositionstart={() => { composing.value = true; }}
							onCompositionend={() => { composing.value = false; }}
							onKeydown={(event) => { if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !composing.value) { event.preventDefault(); void save(event); } }} /></Field>}
						{kind.value === "builtin" && <LoginCard controller={controller} provider={currentSummary.value} onSignOut={remove} onSignedIn={signedIn} />}
					</div>
					{kind.value === "builtin" && currentSummary.value?.configured && <section id="provider-discovery">
						<div class="section-heading"><h3>{t("settings.discoveredModels")}</h3><button class="btn small" id="builtin-provider-refresh" type="button"
							disabled={busy.value || currentSummary.value.refreshing} onClick={() => void discover()}>
							{refreshing.pending.value && <span class="spinner" />}{t(currentSummary.value.refreshing ? "settings.discovering" : "settings.getModels")}</button></div>
						{currentSummary.value.models.length > 0 && <div class="card provider-models" id="provider-discovered-models">
							{currentSummary.value.models.map((model) => <div class="discovered-model" data-model={model.id} title={model.id} key={model.id}>{model.name}</div>)}
						</div>}
						{!currentSummary.value.refreshing && notice.value && <p class="provider-status" id="provider-discovery-status" role="status" data-error={String(!!currentSummary.value.discoveryError)}>
							{notice.value}</p>}
					</section>}
					{kind.value === "custom" && <section id="provider-custom-models">
						<div class="section-heading"><h3>{t("settings.models")}</h3><div class="section-heading-actions">
							<button class="btn small" id="provider-refresh" type="button" disabled={busy.value} onClick={() => void probeCustomModels()}>{t(fetchState.value.kind === "loading" ? "settings.discovering" : "settings.getModels")}</button>
							<button class="btn small" id="provider-add-model" type="button" onClick={() => {
								draft.models.push(defaultModel());
								void nextTick(() => document.querySelector<HTMLInputElement>("#provider-manual-models details:last-child input")?.focus());
							}}><Icon name="plus" size={14} />{t("settings.addModel")}</button>
						</div></div>
						{fetchState.value.kind !== "idle" && <div class="card provider-fetch-panel" id="provider-fetch-panel">
							<div class="provider-fetch-head">
								{fetchState.value.kind === "results" ? <input class="input" id="provider-fetch-search" type="search" autocomplete="off" spellcheck="false" placeholder={t("model.search")}
									aria-label={t("model.search")} value={fetchSearch.value} onInput={(event) => { fetchSearch.value = (event.target as HTMLInputElement).value; }} />
									: <p class="provider-status" id="provider-fetch-status" role="status" data-error={String(fetchState.value.kind === "error")}>{fetchState.value.kind === "error" ? fetchState.value.message : t("settings.discovering")}</p>}
								<button class="icon-btn small" id="provider-fetch-close" type="button" title={t("cancel")} aria-label={t("cancel")} onClick={closeFetch}><Icon name="x" size={14} /></button>
							</div>
							{fetchState.value.kind === "results" && <>
								<button class="btn small ghost" id="provider-fetch-select-all" type="button" disabled={!selectableFetch.value.length}
									onClick={() => {
										const next = new Set(fetchChecked.value);
										for (const row of selectableFetch.value) { if (allFetchSelected.value) next.delete(row.model.id); else next.add(row.model.id); }
										fetchChecked.value = next;
									}}>{t(allFetchSelected.value ? "settings.fetchClearAll" : "selectAll")}</button>
								<div class="provider-fetch-list" id="provider-fetch-list" role="group" aria-label={t("settings.models")}>
									{filteredFetch.value.length ? filteredFetch.value.map(({ model, added }) => <label class="fetch-model-row" data-model={model.id} data-added={String(added)} key={model.id}>
										<input type="checkbox" checked={added || fetchChecked.value.has(model.id)} disabled={added} onChange={(event) => {
											const next = new Set(fetchChecked.value);
											if ((event.target as HTMLInputElement).checked) next.add(model.id); else next.delete(model.id);
											fetchChecked.value = next;
										}} />
										<span>{model.id}</span>
									</label>) : <div class="list-empty" role="status">{t(fetchState.value.models.length ? "model.none" : "settings.emptyCatalog")}</div>}
								</div>
								{fetchState.value.truncated && <p class="provider-fetch-note">{t("settings.fetchTruncated")}</p>}
								<button class="btn primary small" id="provider-import-models" type="button" disabled={!fetchChecked.value.size} onClick={importSelected}>{t("settings.importModels", fetchChecked.value.size)}</button>
							</>}
						</div>}
						{draft.models.length > 0 && <div class="card provider-models" id="provider-manual-models">{draft.models.map((model, index) => (
							<ModelEditor model={model} providers={controller.store.providers.value} invalid={checked.value === "save" && !model.id.trim()}
								remove={() => draft.models.splice(index, 1)} key={modelKey(model)} />
						))}</div>}
					</section>}
					{currentSummary.value && (kind.value === "custom" || (currentSummary.value.configured && currentSummary.value.auth !== "oauth")) &&
						<button class="btn danger" id="provider-delete" type="button" aria-haspopup="dialog" disabled={busy.value} onClick={remove}>
							{t(kind.value === "custom" ? "settings.deleteProvider" : "settings.deleteCredential")}
						</button>}
				</div>
			</section>
		);
	},
});
