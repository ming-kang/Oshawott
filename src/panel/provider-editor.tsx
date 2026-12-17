import { computed, defineComponent, nextTick, reactive, shallowRef, watch, type PropType } from "vue";
import type { ModelApi, ModelConfig, ProviderProfile, ProviderUsage } from "../contracts/chat.ts";
import { PROVIDER_USAGE_CHANGED } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT, PluginError } from "../lib/chord.ts";
import { Icon, Segmented } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { LoginCard } from "./login-card.tsx";
import { DiscoveredModel, Field, ModelEditor } from "./provider-models.tsx";
import { changedModels, editImpact, removalOptions } from "./provider-usage.tsx";
import { baseUrlPlaceholder, connectionNote, defaultModel, modelCapabilitiesText, providerNotice, providerRank, useFirstConnection, validEndpointUrl } from "./provider-utils.ts";
import { errorMessage, toast, toastError, useAction } from "./ui.ts";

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
		const activeOption = shallowRef(0);
		const fetchState = shallowRef<FetchState>({ kind: "idle" });
		const fetchChecked = shallowRef<ReadonlySet<string>>(new Set());
		const fetchSearch = shallowRef("");
		/** Set by a refused save or fetch: from then on the fields that block it are marked until they are filled. */
		const checked = shallowRef<"save" | "fetch">();
		// A refusal was about the provider then shown; another one starts unmarked.
		watch([kind, builtinId], () => { checked.value = undefined; });
		const sheet = shallowRef<HTMLElement>();
		const refuse = (reason: "save" | "fetch", message: string) => {
			checked.value = reason;
			toast(message, "error");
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
		const usage = shallowRef<ProviderUsage | null>(); // undefined while loading, null on failure
		const readUsage = async (provider: string, expected?: ProviderUsage) => {
			let result: ProviderUsage;
			try { result = await controller.requireWorkspace().providerUsage({ provider }, context); }
			catch { throw new Error(t("settings.usageFailed")); }
			if (expected && JSON.stringify(result) !== JSON.stringify(expected)) throw new Error(t("settings.usageChanged"));
			return result;
		};
		const loadUsage = async () => {
			usage.value = undefined;
			try { usage.value = await readUsage(id); }
			catch { usage.value = null; }
		};
		if (existing?.kind === "custom") void loadUsage();
		const usedModels = computed(() => new Set([usage.value?.defaultModel, ...(usage.value?.chats.map((chat) => chat.modelId) ?? [])]));
		const modelKeys = new WeakMap<object, string>();
		const modelKey = (model: ModelConfig) => {
			let key = modelKeys.get(model);
			if (!key) { key = crypto.randomUUID(); modelKeys.set(model, key); }
			return key;
		};
		const summary = (providerId = id) => controller.store.providers.value.find((provider) => provider.id === providerId);
		const currentSummary = computed(() => kind.value === "builtin" ? summary(builtinId.value) : summary());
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
		watch(pickerProviders, () => { activeOption.value = 0; });
		const endpoint = computed(() => connectionNote(draft.api, draft.baseUrl));
		const keyFieldHidden = computed(() => kind.value === "builtin" && (!currentSummary.value || currentSummary.value.apiKey === false));
		const keyMissing = computed(() => !key.value.trim() && !currentSummary.value?.configured);
		const endpointInvalid = computed(() => !!checked.value && !validEndpointUrl(draft.baseUrl));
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
			let imported = 0;
			for (const model of fetchState.value.models) {
				if (!fetchChecked.value.has(model.id) || existing.has(model.id)) continue;
				existing.add(model.id);
				draft.models.push({ ...model, thinkingLevels: [...model.thinkingLevels] });
				imported++;
			}
			closeFetch();
			if (imported) toast(t("settings.importedModels", imported));
		};
		const probeCustomModels = async () => {
			if (busy.value || fetchState.value.kind === "loading") return;
			const rawUrl = draft.baseUrl.trim();
			if (!rawUrl) return refuse("fetch", t("settings.endpointRequired"));
			const baseUrl = validEndpointUrl(rawUrl);
			if (!baseUrl) return refuse("fetch", t("settings.endpointInvalid"));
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
					document.querySelector<HTMLInputElement>("#provider-fetch-search")?.focus({ preventScroll: true });
				} catch (error) {
					if (fetchState.value.kind === "loading") fetchState.value = { kind: "error", message: errorMessage(error) };
					else toastError(error);
				}
			});
		};
		const saveCustom = async (event: Event) => {
			const profile: ProviderProfile = {
				id: draft.id, name: draft.name.trim(), baseUrl: draft.baseUrl.trim(), api: draft.api,
				models: draft.models.map((model) => ({
					id: model.id.trim(), name: model.name.trim() || model.id.trim(), contextWindow: model.contextWindow, maxTokens: model.maxTokens,
					vision: model.vision, thinkingLevels: model.thinkingLevels.length ? [...model.thinkingLevels] : ["off"],
				})),
			};
			if (!profile.name || !profile.baseUrl || profile.models.some((model) => !model.id)) return refuse("save", t("settings.completeFields"));
			if (!validEndpointUrl(profile.baseUrl)) return refuse("save", t("settings.endpointInvalid"));
			for (const model of profile.models) {
				if (!Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1) return refuse("save", t("problem.context", model.id));
				if (!Number.isSafeInteger(model.maxTokens) || model.maxTokens < 1) return refuse("save", t("problem.output", model.id));
			}
			if (keyMissing.value) return refuse("save", t("settings.keyRequired"));
			checked.value = undefined;
			const input = { profile, ...(key.value.trim() ? { key: key.value.trim() } : {}) };
			const persist = () => controller.requireWorkspace().saveProvider(input, context);
			const saved = () => {
				kindLocked.value = true;
				toast(t("settings.providerSaved"));
				finish(profile.id);
			};
			const provider = summary();
			const changes = provider && changedModels(provider, profile);
			if (provider && changes && (changes.removed.size || changes.changed.size)) {
				if (usage.value === undefined) return;
				const active = controller.overlays.current.value;
				const trigger = event.currentTarget;
				await saving.run(loadUsage);
				const reviewed = usage.value;
				if (!reviewed || active !== controller.overlays.current.value) return;
				const content = editImpact(reviewed, changes);
				if (content) {
					if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
					controller.overlays.confirm(event, {
						subject: provider.name, message: t("settings.editUsedModels"), action: t("settings.save"), content,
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
				else refuse("save", t("settings.keyRequired"));
				return;
			}
			await saving.run(async () => {
				await controller.requireWorkspace().setApiKey({ provider: provider.id, key: key.value.trim() }, context);
				toast(t("settings.providerSaved"));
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
				subject: provider.name, disabled: options.disabled, content: options.content,
				message: t(custom ? "settings.deleteProviderHint" : signOut ? "login.signOutHint" : "settings.deleteCredentialHint"),
				action: t(custom ? "settings.deleteProvider" : signOut ? "login.signOut" : "settings.deleteCredential"),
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
				onSuccess: () => {
					toast(t(custom ? "settings.providerDeleted" : signOut ? "login.signedOut" : "settings.credentialDeleted"));
					if (!signOut) finish();
				},
			});
		};
		return () => (
			<section class="sheet" id="provider-editor" role="dialog" aria-modal="true" aria-label={t("settings.providerEditor")} data-busy={String(busy.value)} ref={sheet}>
				<div class="panel-head">
					<button class="icon-btn" id="provider-back" type="button" title={t("settings.backLabel")} aria-label={t("settings.backLabel")} onClick={() => controller.openSettings()}><Icon name="back" size={18} /></button>
					<span class="panel-title">{t(kindLocked.value ? "settings.editProvider" : "settings.addProvider")}</span>
				</div>
				<div class="sheet-body" inert={saving.pending.value}>
					{!kindLocked.value && <section class="section" id="provider-type-section"><h3>{t("settings.providerType")}</h3>
						<Segmented id="provider-kind" label={t("settings.providerType")} selected={kind.value} disabled={busy.value || kindLocked.value}
							options={[{ value: "builtin" as ProviderKind, label: t("settings.providerType.builtin"), id: "provider-kind-builtin" }, { value: "custom" as ProviderKind, label: t("settings.providerType.custom"), id: "provider-kind-custom" }]}
							onChoose={changeKind} /></section>}
					<section class="section"><h3>{t("settings.providerEditor")}</h3><div class="card provider-editor-form">
						{kind.value === "builtin" ? (
							<div class="provider-field" id="builtin-provider-field"><span>{t("settings.builtinProvider")}</span>
								{chosen.value ? <div class="provider-chosen" id="builtin-provider-chosen" data-provider={chosen.value.id}>
									<span class="provider-chosen-name">{chosen.value.name}</span>{chosen.value.oauth && <span class="pill" data-on="true">{t("settings.signInBadge")}</span>}
									{!kindLocked.value && (loginSession.value === undefined || loginSession.value.status === "failed") && <button class="btn small" id="builtin-provider-change" type="button" disabled={busy.value}
										onClick={() => void controller.overlays.leave(dirty(), () => {
											builtinId.value = key.value = "";
											void nextTick(() => searchInput.value?.focus({ preventScroll: true }));
										})}>{t("settings.changeProvider")}</button>}
								</div> : (
									<div class="provider-picker">
										{offered.value.length > 0 && <input class="input" id="builtin-provider-search" type="search" autocomplete="off" spellcheck="false"
											placeholder={t("settings.searchProviders")} aria-label={t("settings.searchProviders")} role="combobox" aria-autocomplete="list"
											aria-expanded="true" aria-controls="builtin-provider-list" aria-activedescendant={pickerProviders.value.length ? `builtin-provider-option-${activeOption.value}` : undefined}
											value={search.value} disabled={busy.value} ref={searchInput}
											onInput={(event) => { search.value = (event.target as HTMLInputElement).value; }}
											onKeydown={(event) => {
												if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); activeOption.value = Math.max(0, Math.min(activeOption.value + (event.key === "ArrowDown" ? 1 : -1), pickerProviders.value.length - 1)); }
												else if (event.key === "Home" || event.key === "End") { event.preventDefault(); activeOption.value = event.key === "Home" ? 0 : pickerProviders.value.length - 1; }
												else if (event.key === "Enter") { event.preventDefault(); const provider = pickerProviders.value[activeOption.value]; if (provider) void pick(provider.id); }
											}} />}
										<div class="menu-list provider-list" id="builtin-provider-list" role="listbox" aria-label={t("settings.builtinProvider")}>
											{pickerProviders.value.length ? pickerProviders.value.map((provider, index) => (
												<button class={{ "menu-item provider-option": true, active: activeOption.value === index }} id={`builtin-provider-option-${index}`} type="button" role="option"
													tabindex={-1} aria-selected="false" data-provider={provider.id} onClick={() => void pick(provider.id)}>
													<span class="menu-item-name">{provider.name}{!provider.apiKey && <span class="menu-item-details">{t("settings.signInOnly")}</span>}</span>
													{provider.oauth && <span class="pill" data-on="true">{t("settings.signInBadge")}</span>}
												</button>
											)) : <div class="list-empty" role="status">{t(search.value ? "settings.noProviderMatch" : "settings.noBuiltinProviders")}</div>}
										</div>
									</div>
								)}
							</div>
						) : (
							<>
								<Field label={t("settings.providerName")}><input class="input" id="provider-name" autocomplete="off" value={draft.name}
									aria-invalid={checked.value === "save" && !draft.name.trim()}
									onInput={(event) => { draft.name = (event.target as HTMLInputElement).value; }} /></Field>
								<div class="provider-field-group"><Field label={t("settings.providerEndpoint")}><input class="input" id="provider-base-url" placeholder={baseUrlPlaceholder(draft.api)}
									autocomplete="off" spellcheck="false" value={draft.baseUrl} aria-invalid={endpointInvalid.value} onInput={(event) => { draft.baseUrl = (event.target as HTMLInputElement).value; }} /></Field>
									{endpoint.value && <span class="provider-field-note" id="provider-endpoint-hint" data-warning={String(endpoint.value.warning)}>{endpoint.value.text}</span>}</div>
								<Field label={t("settings.providerApi")}><select class="input" id="provider-api" value={draft.api} onChange={(event) => { draft.api = (event.target as HTMLSelectElement).value as ModelApi; }}>
									<option value="openai-responses">OpenAI Responses</option><option value="openai-completions">OpenAI Chat Completions</option><option value="anthropic-messages">Anthropic Messages</option>
								</select></Field>
							</>
						)}
						{!keyFieldHidden.value && <Field label="API Key"><input class="input" id="provider-key" type="password" autocomplete="off" spellcheck="false"
							placeholder={currentSummary.value?.configured ? t("settings.keepKey") : t("settings.keyPlaceholder")} value={key.value} ref={keyInput}
							aria-invalid={checked.value === "save" && keyMissing.value}
							onInput={(event) => { key.value = (event.target as HTMLInputElement).value; }}
							onCompositionstart={() => { composing.value = true; }}
							onCompositionend={() => { composing.value = false; }}
							onKeydown={(event) => { if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !composing.value) { event.preventDefault(); void save(event); } }} /></Field>}
						{kind.value === "builtin" && <LoginCard controller={controller} provider={currentSummary.value} onSignOut={remove} onSignedIn={signedIn} />}
					</div></section>
					{kind.value === "builtin" && currentSummary.value?.configured && <section class="section" id="provider-discovery">
						<div class="section-heading"><h3>{t("settings.discoveredModels")}</h3><button class="btn small" id="builtin-provider-refresh" type="button"
							disabled={busy.value || currentSummary.value.refreshing} onClick={() => void discover()}>
							{refreshing.pending.value && <span class="spinner" />}{t(currentSummary.value.refreshing ? "settings.discovering" : "settings.getModels")}</button></div>
						<div class="provider-models" id="provider-discovered-models">{currentSummary.value.models.length ? currentSummary.value.models.map((model) => <DiscoveredModel model={model} key={model.id} />) : <div class="list-empty">{t("settings.noDiscoveredModels")}</div>}</div>
						{(currentSummary.value.refreshing || currentSummary.value.discoveryError) && <p class="provider-status" id="provider-discovery-status" role="status" data-error={String(!currentSummary.value.refreshing && Boolean(currentSummary.value.discoveryError))}>
							{providerNotice(currentSummary.value)}</p>}
					</section>}
					{kind.value === "custom" && <section class="section" id="provider-custom-models">
						<div class="section-heading"><h3>{t("settings.models")}</h3><div class="section-heading-actions">
							<button class="btn small" id="provider-refresh" type="button" disabled={busy.value} onClick={() => void probeCustomModels()}>{t(fetchState.value.kind === "loading" ? "settings.discovering" : "settings.getModels")}</button>
							<button class="btn small" id="provider-add-model" type="button" onClick={() => {
								draft.models.push(defaultModel());
								void nextTick(() => document.querySelector<HTMLInputElement>("#provider-manual-models details:last-child input")?.focus());
							}}><Icon name="plus" size={14} />{t("settings.addModel")}</button>
						</div></div>
						{fetchState.value.kind !== "idle" && <div class="card provider-fetch-panel" id="provider-fetch-panel">
							<div class="provider-fetch-head"><div class="provider-fetch-title-row"><strong class="provider-fetch-title">{t("settings.fetchTitle")}</strong>
								<span class="provider-fetch-count">{fetchState.value.kind === "results" ? t("settings.fetchCount", fetchState.value.models.length) : ""}</span></div>
								<button class="icon-btn small" id="provider-fetch-close" type="button" title={t("settings.cancel")} aria-label={t("settings.cancel")} onClick={closeFetch}><Icon name="x" size={14} /></button></div>
							{fetchState.value.kind === "loading" || fetchState.value.kind === "error" ? <p class="provider-status" id="provider-fetch-status" role="status" data-error={String(fetchState.value.kind === "error")}>
								{fetchState.value.kind === "loading" ? t("settings.discovering") : fetchState.value.message}</p> : (
								<div class="provider-fetch-body">
									<input class="input" id="provider-fetch-search" type="search" autocomplete="off" spellcheck="false" placeholder={t("settings.fetchSearch")}
										aria-label={t("settings.fetchSearch")} value={fetchSearch.value} onInput={(event) => { fetchSearch.value = (event.target as HTMLInputElement).value; }} />
									<div class="provider-fetch-toolbar"><button class="btn small" id="provider-fetch-select-all" type="button" disabled={!selectableFetch.value.length}
										onClick={() => {
											const next = new Set(fetchChecked.value);
											for (const row of selectableFetch.value) { if (allFetchSelected.value) next.delete(row.model.id); else next.add(row.model.id); }
											fetchChecked.value = next;
										}}>{t(allFetchSelected.value ? "settings.fetchClearAll" : "settings.fetchSelectAll")}</button>
										<span class="provider-fetch-selected">{t("settings.fetchSelected", fetchChecked.value.size)}</span></div>
									<div class="provider-fetch-list" id="provider-fetch-list" role="group" aria-label={t("settings.fetchTitle")}>
										{fetchState.value.models.length === 0 ? <div class="list-empty" role="status">{t("settings.fetchEmpty")}</div>
											: filteredFetch.value.length === 0 ? <div class="list-empty" role="status">{t("settings.fetchNoMatch")}</div>
												: filteredFetch.value.map(({ model, added }) => <label class="fetch-model-row" data-model={model.id} data-added={String(added)} key={model.id}>
													<input type="checkbox" checked={added || fetchChecked.value.has(model.id)} disabled={added} onChange={(event) => {
														const next = new Set(fetchChecked.value);
														if ((event.target as HTMLInputElement).checked) next.add(model.id); else next.delete(model.id);
														fetchChecked.value = next;
													}} />
													<span class="fetch-model-info"><strong>{model.id}</strong>{model.name && model.name !== model.id && <span class="fetch-model-name">{model.name}</span>}
														<span class="model-capabilities">{modelCapabilitiesText(model, true)}</span></span>{added && <span class="pill">{t("settings.fetchAdded")}</span>}
												</label>)}
									</div>
									{fetchState.value.truncated && <p class="provider-fetch-note">{t("settings.fetchTruncated")}</p>}
									<div class="provider-fetch-actions"><button class="btn primary small" id="provider-import-models" type="button" disabled={!fetchChecked.value.size} onClick={importSelected}>
										{fetchChecked.value.size ? t("settings.importModels", fetchChecked.value.size) : t("settings.importNone")}</button>
										<button class="btn small" id="provider-fetch-cancel" type="button" onClick={closeFetch}>{t("settings.cancel")}</button></div>
								</div>
							)}
						</div>}
						{existing && !usage.value && <p class="provider-status" role="status" data-error={String(usage.value === null)}>{t(usage.value === null ? "settings.usageFailed" : "settings.usageLoading")}</p>}
						<div class="provider-models" id="provider-manual-models">{draft.models.length ? draft.models.map((model, index) => (
							<ModelEditor model={model} inUse={usedModels.value.has(model.id.trim())} providers={controller.store.providers.value} invalid={checked.value === "save" && !model.id.trim()}
								remove={() => draft.models.splice(index, 1)} key={modelKey(model)} />
						)) : <div class="list-empty">{t("settings.noModels")}</div>}</div>
					</section>}
					<section class="section provider-footer"><div class="provider-actions">
						{!keyFieldHidden.value && <button class="btn primary" id="provider-save" type="button" disabled={busy.value || (existing?.kind === "custom" && usage.value === undefined) || (kind.value === "builtin" && !builtinId.value)} onClick={save}>
							{saving.pending.value && <span class="spinner" />}{t("settings.save")}</button>}
						{currentSummary.value && (kind.value === "custom" || (currentSummary.value.configured && currentSummary.value.auth !== "oauth")) &&
							<button class="btn danger" id="provider-delete" type="button" aria-haspopup="dialog" disabled={busy.value} onClick={remove}>
								{t(kind.value === "custom" ? "settings.deleteProvider" : "settings.deleteCredential")}
							</button>}
					</div></section>
				</div>
			</section>
		);
	},
});
