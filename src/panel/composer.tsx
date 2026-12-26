import { computed, defineComponent, nextTick, shallowRef, watch } from "vue";
import type { PropType } from "vue";
import { ext } from "../platform/webext.ts";
import { AttachmentButton, AttachmentTray, Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { useMentions } from "./mention-menu.tsx";
import { modelName, supportedThinkingLevels, supportsVision } from "./models.ts";
import { OpenedTabs } from "./opened-tabs.tsx";
import { droppedFiles } from "./workspace/uploads.ts";
import { showTab } from "./tab.ts";
import { UploadStrip } from "./workspace/view.tsx";
import { toastError } from "./ui.ts";

export const Composer = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const { composer, store, session, tabs } = controller;
		const root = shallowRef<HTMLElement>();
		const composing = shallowRef(false);
		const mentions = useMentions(controller);
		const working = shallowRef<{ id: number; title?: string }>();
		const faviconFailed = shallowRef(false);
		const stop = computed(() => store.busy.value && !composer.hasContent.value);
		const thinkingLevels = computed(() => supportedThinkingLevels(store.providers.value, store.model.value));
		const visionBlocked = computed(() => composer.attachments.hasImages && !supportsVision(store.providers.value, store.model.value));
		const deliveryLabel = computed(() => t(store.busyMode.value === "steer" ? "queue.steer" : "queue.followUp"));

		watch(store.busy, (busy) => { document.body.dataset.busy = String(busy); }, { immediate: true });
		watch(() => composer.text, () => void nextTick(() => composer.resize()));
		watch(() => tabs.current.value?.url, () => { faviconFailed.value = false; });
		watch([store.busy, session.target, tabs.current], ([busy, target]) => {
			const id = busy && target !== null && target !== tabs.current.value?.id ? target : null;
			if (id === working.value?.id || (id === null && !working.value)) return;
			working.value = id === null ? undefined : { id };
			if (id !== null) {
				void ext.tabs.get(id).then((tab) => tab.title || tab.url || "", () => "").then((title) => {
					if (working.value?.id === id) working.value = { id, title };
				});
			}
		}, { immediate: true });

		const tabState = () => {
			if (store.live.value?.compactions?.length) return <span class="tab-compacting" role="status"><span class="spinner" />{t("tab.compacting")}</span>;
			const title = working.value?.title;
			if (title) {
				const label = t("tab.working", title);
				return (
					<button class="tab-working" id="working-tab" type="button" title={label}
						onClick={() => void showTab(working.value!.id).catch(() => undefined)}>
						<span class="spinner" /><span class="name">{label}</span>
					</button>
				);
			}
			const tab = tabs.current.value;
			return <>{tab && !tab.available && <span class="tab-note">{t("tab.unavailable")}</span>}<OpenedTabs controller={controller} /></>;
		};
		const context = () => {
			const tab = tabs.current.value;
			return (
				<div class="context-row" id="context">
					<span class="tab-info" id="tab-chip" data-available={String(!!tab?.available)} title={tab?.url}>
						{tab?.favIconUrl && !faviconFailed.value
							? <img src={tab.favIconUrl} alt="" width={14} height={14} referrerpolicy="no-referrer" onError={() => { faviconFailed.value = true; }} />
							: <Icon name="globe" size={14} />}
						<span class="name">{tab ? tab.title : t("tab.none")}</span>
					</span>
					{tabState()}
				</div>
			);
		};

		return () => {
			const busy = store.busy.value;
			const hasContent = composer.hasContent.value;
			const ref = store.model.value;
			const ready = store.ready.value;
			const loading = !session.loaded || session.status === "loading";
			const modelLabel = ref ? modelName(store.providers.value, ref)
				: store.hasModels.value ? t("model.choose") : store.connected.value.length ? t("model.empty") : t("model.connect");
			const thinkingLabel = store.thinking.value;
			const sendLabel = store.needsSetup.value ? t("model.connect") : stop.value ? t("composer.stop") : busy ? deliveryLabel.value : t("composer.send");
			return (
				<div class="composer" id="composer" data-drop-label={t("attachments.drop")} ref={root}
					onDragover={(event) => {
						if (!event.dataTransfer?.types.includes("Files")) return;
						event.preventDefault();
						event.dataTransfer.dropEffect = "copy";
						if (root.value) root.value.dataset.dragging = "true";
					}}
					onDragleave={(event) => {
						if (!(event.relatedTarget instanceof Node) || !root.value?.contains(event.relatedTarget)) delete root.value?.dataset.dragging;
					}}
					onDrop={(event) => {
						if (!event.dataTransfer?.types.includes("Files")) return;
						event.preventDefault();
						delete root.value?.dataset.dragging;
						void controller.addDropped(droppedFiles(event.dataTransfer)).catch(toastError);
					}}>
					{mentions.menu()}
					{context()}
					<div class="composer-body">
						<UploadStrip controller={controller} />
						{ref && !store.configuration.value && (
							<div class="composer-notice" id="model-warning" role="alert">
								<Icon name="alert" size={15} />
								<span>{t("model.unavailable", `${ref.provider} / ${ref.modelId}`)}</span>
								{store.hasModels.value ? <button class="btn small" type="button" onClick={() => controller.openModelMenu()}>{t("model.choose")}</button>
									: <button class="btn small" type="button" onClick={() => controller.openSettings()}>{t("model.manage")}</button>}
							</div>
						)}
						{ready && visionBlocked.value && (
							<div class="composer-notice" id="vision-warning" role="alert">
								<Icon name="alert" size={15} /><span>{t("problem.vision", ref ? modelName(store.providers.value, ref) : t("model.choose"))}</span>
								<button class="btn small" type="button" onClick={() => controller.openModelMenu()}>{t("model.choose")}</button>
							</div>
						)}
						<AttachmentTray picker={composer.attachments} />
						<textarea id="prompt" rows={1} placeholder={t("composer.placeholder")}
							aria-label={t("composer.placeholder")} aria-autocomplete="list" {...mentions.inputAttrs()} value={composer.text} ref={composer.prompt}
							onInput={(event) => {
								composer.editText((event.target as HTMLTextAreaElement).value);
								mentions.update();
							}}
							onClick={mentions.update} onBlur={mentions.hide}
							onKeyup={(event) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) mentions.update(); }}
							onCompositionstart={() => { composing.value = true; }}
							onCompositionend={() => { composing.value = false; }}
							onKeydown={(event) => {
								if (mentions.keydown(event)) return;
								if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 || composing.value) return;
								event.preventDefault();
								void controller.send();
							}}
							onPaste={(event) => {
								const files = [...event.clipboardData?.files ?? []];
								if (!files.length) return;
								event.preventDefault();
								void composer.attachments.addFiles(files);
							}} />
						<div class="composer-bar">
							<button class="model-btn" id="model" type="button" title={modelLabel} hidden={loading || store.needsSetup.value}
								aria-haspopup={store.connected.value.length ? "listbox" : "dialog"} data-attention={String(!ready)}
								disabled={session.configuring !== undefined} ref={composer.modelButton} onClick={() => controller.openModelMenu()}>
								<span class="model-name">{modelLabel}</span><Icon name="chevron" size={12} />
							</button>
							<button class="model-btn thinking-btn" id="thinking" type="button" aria-haspopup="listbox" data-level={store.thinking.value}
								hidden={!ready || !ref || thinkingLevels.value.length < 2}
								disabled={session.configuring !== undefined} title={`${t("thinking.menuTitle")}: ${thinkingLabel}`} aria-label={`${t("thinking.menuTitle")}: ${thinkingLabel}`}
								ref={composer.thinkingButton} onClick={() => controller.openThinkingMenu()}>
								<Icon name="bulb" size={14} /><span class="model-name">{thinkingLabel}</span><Icon name="chevron" size={12} />
							</button>
							<AttachmentButton picker={composer.attachments} />
							<button class="send-btn stop-btn" id="stop" type="button" title={t("composer.stop")} aria-label={t("composer.stop")} hidden={!busy || !hasContent}
								ref={composer.stopButton} onClick={() => controller.requestStop(composer.stopButton.value!)}><Icon name="stop" size={16} /></button>
							<button class="send-btn" id="send" type="button" data-mode={stop.value ? "stop" : "send"}
								disabled={store.sending.value || (!stop.value && (!hasContent || (!ready && !store.needsSetup.value)))}
								title={store.needsSetup.value || stop.value ? sendLabel : `${sendLabel} (Enter)`} aria-label={sendLabel}
								ref={composer.sendButton} onClick={() => stop.value ? controller.requestStop(composer.sendButton.value!) : void controller.send()}>
								<Icon name={stop.value ? "stop" : "send"} size={16} />
							</button>
						</div>
					</div>
				</div>
			);
		};
	},
});
