import { computed, defineComponent, shallowRef, watch, type PropType } from "vue";
import type { ProviderSummary } from "../contracts/providers.ts";
import type { BusyMode, Preference } from "../contracts/settings.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { type LanguagePreference, saveLanguage, savedLanguagePreference } from "../lib/language.ts";
import { ext } from "../platform/webext.ts";
import { Icon, Segmented } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { availableModel, modelName } from "./models.ts";
import { providerNotice, useFirstConnection } from "./provider-utils.ts";
import { applyTheme, savedTheme, type Theme } from "./theme.ts";
import { download, useAction } from "./ui.ts";

const context = BACKGROUND_CONTEXT;

export const SettingsSheet = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const theme = shallowRef<Theme>(savedTheme());
		const refresh = useAction();
		const connection = useFirstConnection(controller);
		const defaultLabel = computed(() => {
			const model = controller.store.defaultModel.value;
			if (!model) return t("settings.defaultUnset");
			const providers = controller.store.providers.value;
			const label = modelName(providers, model);
			return availableModel(providers, model) ? label : t("settings.defaultUnavailable", label);
		});
		const providerRow = (provider: ProviderSummary) => {
			const notice = providerNotice(provider);
			const retry = () => refresh.run(async () => {
				await controller.engine.providers.refreshProvider({ provider: provider.id }, context);
				connection.refreshed(provider);
			});
			return (
				<div class="provider" data-provider={provider.id} key={provider.id}>
					<button class="setting-row provider-head" type="button" aria-haspopup="dialog" onClick={() => controller.openProviderEditor(provider.id)}>
						<span class="provider-name">{provider.name}</span>
						{!provider.configured && <span class="pill">{t("settings.notConfigured")}</span>}
						<Icon name="chevron" size={14} />
					</button>
					{notice && <div class="provider-notice">
						<span role="status" class="provider-status" data-error={String(!provider.refreshing && provider.discoveryFailed)}>{notice}</span>
						{!provider.refreshing && provider.kind === "builtin" &&
							<button type="button" class="btn small" disabled={refresh.pending.value} onClick={retry}>{t("failure.retry")}</button>}
					</div>}
				</div>
			);
		};
		const { pending: deliveryPending, run: runDelivery } = useAction();
		const { pending: preferencePending, run: runPreference } = useAction();
		const { pending: instructionsPending, run: runInstructions } = useAction();
		const instructionsDraft = shallowRef("");
		const instructionsBaseline = shallowRef("");
		const instructionsDirty = computed(() => instructionsDraft.value !== instructionsBaseline.value);
		controller.overlays.protectSheet(() => instructionsDirty.value, () => instructionsPending.value);
		const chooseLanguage = (language: LanguagePreference) => {
			if (language === savedLanguagePreference()) return;
			void controller.overlays.leavePage(true, () => {
				saveLanguage(language);
				location.reload();
			});
		};
		const awaitingSync = shallowRef<string>();
		const instructionsOpen = shallowRef(false);
		const waiting = computed(() => awaitingSync.value !== undefined);
		const conflict = computed(() => instructionsDirty.value && !waiting.value && controller.store.instructions.value !== instructionsBaseline.value);
		const instructionsForcedOpen = computed(() => instructionsDirty.value || waiting.value);
		watch([controller.store.instructions, instructionsPending, awaitingSync, instructionsDirty], ([value, pending]) => {
			if (pending) return;
			if (waiting.value && value !== awaitingSync.value) return;
			awaitingSync.value = undefined;
			if (!instructionsDirty.value) {
				instructionsDraft.value = value;
				instructionsBaseline.value = value;
			}
		}, { immediate: true });

		const chooseDelivery = (mode: BusyMode) => runDelivery(async () => {
			const source = controller.engine.settings;
			if (source.busyMode.value !== mode) await source.setBusyMode(mode, context);
		});
		const setPreference = (key: Preference, enabled: boolean) => void runPreference(() => controller.engine.settings.setPreference({ key, enabled }, context));
		const preference = (key: Preference) => (
			<label class="setting-row">
				<span>{t(`settings.${key}`)}</span>
				<input type="checkbox" id={`settings-${key}`} checked={controller.store.preferences.value[key]}
					disabled={preferencePending.value || !controller.session.engine}
					onChange={(event) => setPreference(key, (event.target as HTMLInputElement).checked)} />
			</label>
		);
		const setNotifications = (input: HTMLInputElement) => {
			const { checked } = input;
			// Asked for before anything else: the browser shows its prompt only while it handles the click.
			const allowed = checked ? ext.permissions.request({ permissions: ["notifications"] }) : Promise.resolve(true);
			void runPreference(async () => {
				if (await allowed) await controller.engine.settings.setPreference({ key: "notifications", enabled: checked }, context);
				else input.checked = false;
			});
		};
		const permission = (key: "confirmActions" | "pageCode", offLabel: string) => (
			<div class="setting-row">
				<span>{t(`settings.${key}`)}</span>
				<Segmented id={`settings-${key}`} label={t(`settings.${key}`)} selected={controller.store.preferences.value[key] ? "on" : "off"}
					disabled={preferencePending.value || !controller.session.engine}
					options={[{ value: "off", label: offLabel }, { value: "on", label: t("settings.ask") }]}
					onChoose={(choice) => setPreference(key, choice === "on")} />
			</div>
		);
		const mutateInstructions = async (instructions?: string) => {
			const source = controller.engine.settings;
			const updated = instructions === undefined ? await source.resetInstructions(context) : await source.setInstructions({ instructions }, context);
			instructionsDraft.value = instructionsBaseline.value = updated;
			awaitingSync.value = updated;
		};
		const restore = (event: MouseEvent) => controller.overlays.confirm(event, {
			subject: t("settings.instructionsRestoreTitle"), action: t("settings.instructionsRestore"),
			run: () => mutateInstructions(),
		});

		const exporting = useAction();
		const exportToolErrors = () => exporting.run(async () => {
			const { total, summary, errors } = await controller.engine.settings.exportToolErrors(context);
			const exportedAt = new Date().toISOString();
			const time = (at: number) => new Date(at).toISOString();
			const report = {
				formatVersion: 2, version: ext.runtime.getManifest().version, browser: navigator.userAgent, exportedAt, total,
				summary: summary.map((group) => ({ ...group, first: time(group.first), last: time(group.last) })),
				errors: errors.map((error) => ({ ...error, at: time(error.at) })),
			};
			download(new Blob([JSON.stringify(report, null, "\t")], { type: "application/json" }), `oshawott-tool-errors-${exportedAt.slice(0, 10)}.json`);
		});
		const clearToolErrors = (event: MouseEvent) => controller.overlays.confirm(event, {
			subject: t("settings.toolErrorsClearTitle"), action: t("settings.toolErrorsClear"),
			run: () => controller.engine.settings.clearToolErrors(context),
		});

		return () => {
			const toolErrors = controller.store.toolErrors.value;
			const providers = controller.store.providers.value.filter((provider) => provider.kind === "custom" || provider.configured);
			return (
				<section class="sheet" id="settings" role="dialog" aria-modal="true" aria-label={t("settings.title")}>
					<div class="panel-head">
						<button class="icon-btn" id="settings-back" type="button" title={t("back")} aria-label={t("back")} onClick={() => controller.overlays.close()}><Icon name="back" size={18} /></button>
						<span class="panel-title">{t("settings.title")}</span>
					</div>
					<div class="sheet-body">
						<section class="settings-group" id="providers">
							<div class="section-heading"><h3>{t("settings.providers")}</h3></div>
							<div class="card settings-card">
								{providers.map(providerRow)}
								<button class="setting-row" id="add-provider" type="button" aria-haspopup="dialog" onClick={() => controller.openProviderEditor()}>
									<Icon name="plus" size={14} /><span>{t("settings.addProvider")}</span>
								</button>
							</div>
						</section>
						<section class="settings-group">
							<div class="section-heading"><h3>{t("settings.conversation")}</h3></div>
							<div class="card settings-card">
								<button class="setting-row provider-head" type="button" id="default-model"
									disabled={!controller.session.engine || controller.session.configuring !== undefined}
									aria-haspopup={controller.store.connected.value.length ? "listbox" : "dialog"}
									onClick={(event) => controller.openModelMenu(event.currentTarget as HTMLElement)}>
									<span>{t("settings.defaultModel")}</span>
									<span class="setting-value" id="default-model-value">{defaultLabel.value}</span><Icon name="chevron" size={14} />
								</button>
								{preference("autoCompaction")}
								{preference("autoRetry")}
								<div class="setting-row">
									<span>{t("settings.messaging")}</span>
									<Segmented id="settings-delivery" label={t("settings.messaging")} selected={controller.store.busyMode.value}
										disabled={deliveryPending.value} options={[{ value: "steer", label: t("queue.steer") }, { value: "followUp", label: t("queue.followUp") }]}
										onChoose={(mode) => void chooseDelivery(mode)} />
								</div>
								<details class="fold" id="settings-instructions-details" open={instructionsForcedOpen.value || instructionsOpen.value}
									onToggle={(event) => {
										const details = event.target as HTMLDetailsElement;
										instructionsOpen.value = details.open;
										if (instructionsForcedOpen.value && !details.open) details.open = true;
									}}>
									<summary class="setting-row">
										<span id="settings-instructions-label">{t("settings.instructions")}</span>
										<Icon name="chevron" size={14} />
									</summary>
									<div class="fold-body">
										<textarea class="instructions-input" id="settings-instructions" rows={9} spellcheck="false"
											aria-labelledby="settings-instructions-label" aria-describedby="settings-instructions-status"
											value={instructionsDraft.value} disabled={instructionsPending.value || !controller.session.engine}
											onInput={(event) => {
												awaitingSync.value = undefined;
												instructionsDraft.value = (event.target as HTMLTextAreaElement).value;
											}} />
										<div class="instructions-actions">
											<button class="btn primary small" id="instructions-save" type="button" disabled={!instructionsDirty.value || instructionsPending.value || !controller.session.engine}
												onClick={() => void runInstructions(() => mutateInstructions(instructionsDraft.value))}>{t("save")}</button>
											<button class="btn small" id="instructions-restore" type="button" aria-haspopup="dialog"
												disabled={instructionsPending.value || !controller.session.engine} onClick={restore}>
												{t("settings.instructionsRestore")}
											</button>
										</div>
										{(conflict.value || waiting.value) && !instructionsPending.value && (
											<div class="instructions-status" id="settings-instructions-status" role="status">
												<span>{t(conflict.value ? "settings.instructionsChangedElsewhere" : "settings.instructionsWaitingForSync")}</span>
												<button class="btn small" id="instructions-load-latest" type="button" disabled={!controller.session.engine}
													onClick={() => void controller.overlays.leave(instructionsDirty.value, () => {
														awaitingSync.value = undefined;
														instructionsDraft.value = instructionsBaseline.value = controller.store.instructions.value;
													})}>{t("settings.instructionsLoadLatest")}</button>
											</div>
										)}
									</div>
								</details>
							</div>
						</section>
						<section class="settings-group">
							<div class="section-heading"><h3>{t("settings.pages")}</h3></div>
							<div class="card settings-card">
								{permission("confirmActions", t("settings.allow"))}
								{permission("pageCode", t("settings.deny"))}
								{ext.debugger && preference("nativeInput")}
							</div>
						</section>
						<section class="settings-group">
							<div class="section-heading"><h3>{t("settings.general")}</h3></div>
							<div class="card settings-card">
								<div class="setting-row">
									<span>{t("settings.appearance")}</span>
									<Segmented label={t("settings.appearance")} selected={theme.value}
										options={(["system", "light", "dark"] as const).map((value) => ({ value, label: t(`settings.theme.${value}`) }))}
										onChoose={(value) => { applyTheme(value); theme.value = value; }} />
								</div>
								<div class="setting-row">
									<span>{t("settings.language")}</span>
									<Segmented id="settings-language" label={t("settings.language")} selected={savedLanguagePreference()}
										options={[{ value: "system" as LanguagePreference, label: t("settings.theme.system") }, { value: "zh-CN" as LanguagePreference, label: "中文" }, { value: "en" as LanguagePreference, label: "English" }]}
										onChoose={chooseLanguage} />
								</div>
								<label class="setting-row">
									<span>{t("settings.notifications")}</span>
									<input type="checkbox" id="settings-notifications" checked={controller.store.preferences.value.notifications}
										disabled={preferencePending.value || !controller.session.engine}
										onChange={(event) => setNotifications(event.target as HTMLInputElement)} />
								</label>
								{toolErrors > 0 && <div class="setting-row" id="settings-tool-errors">
									<span class="setting-label">{t("settings.toolErrors", toolErrors)}</span>
									<button class="btn small ghost" id="tool-errors-clear" type="button" aria-haspopup="dialog"
										disabled={!controller.session.engine} onClick={clearToolErrors}>{t("settings.toolErrorsClear")}</button>
									<button class="btn small" id="tool-errors-export" type="button"
										disabled={exporting.pending.value || !controller.session.engine} onClick={() => void exportToolErrors()}>{t("settings.toolErrorsExport")}</button>
								</div>}
							</div>
						</section>
						<footer class="about">Oshawott {ext.runtime.getManifest().version}</footer>
					</div>
				</section>
			);
		};
	},
});
