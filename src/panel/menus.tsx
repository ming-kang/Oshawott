import { computed, defineComponent, nextTick, onMounted, ref, shallowRef, watch, type PropType } from "vue";
import type { ChatSummary, ModelRef, ThinkingLevel } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { t } from "./i18n/index.ts";
import { compactTokens, sameModel } from "./models.ts";
import type { PanelController } from "./controller.ts";
import { providerNotice } from "./provider-utils.ts";
import { Icon } from "./components.tsx";
import { toast, toastError } from "./ui.ts";

const context = BACKGROUND_CONTEXT;

export const ModelMenu = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true }, forDefault: Boolean },
	setup(props) {
		const { controller } = props;
		const selected = computed(() => props.forDefault ? controller.store.defaultModel.value ?? undefined : controller.store.model.value);
		const manage = shallowRef<HTMLButtonElement>();
		const query = ref("");
		const search = shallowRef<HTMLInputElement>();
		const list = shallowRef<HTMLElement>();
		const active = ref(0);
		const groups = computed(() => {
			let index = 0;
			const term = query.value.trim().toLowerCase();
			return controller.store.connected.value
				.map((provider) => ({
					provider,
					models: provider.models
						.filter((model) => !term || `${provider.name} ${model.name} ${model.id}`.toLowerCase().includes(term))
						.map((model) => ({ model, index: index++ })),
				}))
				.filter(({ provider, models }) => models.length || (!provider.models.length && provider.name.toLowerCase().includes(term)));
		});
		const options = computed(() => groups.value.flatMap((group) => group.models.map(({ model, index }) => ({
			index, ref: { provider: group.provider.id, modelId: model.id },
		}))));
		const activate = (index: number) => {
			const count = options.value.length;
			active.value = count ? Math.max(0, Math.min(index, count - 1)) : 0;
			void nextTick(() => list.value?.querySelector(`#model-option-${active.value}`)?.scrollIntoView({ block: "nearest" }));
		};
		watch(options, (items) => {
			const index = items.findIndex((item) => sameModel(selected.value, item.ref));
			activate(index >= 0 ? index : 0);
		}, { immediate: true });
		onMounted(() => search.value?.focus());
		const pick = async (model: ModelRef) => {
			const menu = controller.overlays.current.value;
			if (props.forDefault) await controller.requireWorkspace().setDefaultConfiguration({ model }, context);
			else await controller.session.configure({ model, thinkingLevel: controller.store.thinkingFor(model) });
			if (menu === controller.overlays.current.value) controller.overlays.closeIf("model");
		};
		return () => (
			<div class="popover" id="model-menu">
				<input class="menu-search" type="search" placeholder={t("model.search")} aria-label={t("model.search")}
					role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="model-options"
					aria-activedescendant={options.value.length ? `model-option-${active.value}` : undefined}
					value={query.value} ref={search}
					onInput={(event) => { query.value = (event.target as HTMLInputElement).value; }}
					onKeydown={(event) => {
						if (event.key === "Tab" && !event.shiftKey && manage.value) {
							event.preventDefault();
							manage.value.focus();
						} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							event.preventDefault();
							activate(active.value + (event.key === "ArrowDown" ? 1 : -1));
						} else if (event.key === "Home" || event.key === "End") {
							event.preventDefault();
							activate(event.key === "Home" ? 0 : options.value.length - 1);
						} else if (event.key === "Enter") {
							event.preventDefault();
							const option = options.value[active.value];
							if (option) void pick(option.ref).catch(toastError);
						}
					}} />
				<div class="menu-list" id="model-options" role="listbox" aria-label={t("model.choose")} ref={list}>
					{groups.value.length ? groups.value.map(({ provider, models }) => (
						<>
							<div class="menu-group">{provider.name}
								{!models.length && <small class="setting-hint">{providerNotice(provider)}</small>}
							</div>
							{models.map(({ model, index }) => {
								const ref = { provider: provider.id, modelId: model.id };
								const chosen = sameModel(selected.value, ref);
								return (
									<button class={{ "menu-item": true, active: active.value === index }} id={`model-option-${index}`} type="button" role="option"
										tabindex={-1} aria-selected={chosen} data-provider={provider.id} data-model={model.id}
										onMouseenter={() => { active.value = index; }} onClick={() => void pick(ref).catch(toastError)}>
										<span class="menu-item-name">{model.name}<span class="menu-item-details">{[
											model.name !== model.id ? model.id : "", compactTokens(model.contextWindow), model.vision ? t("model.vision") : "",
										].filter(Boolean).join(" · ")}</span></span>
										{chosen && <Icon name="check" size={14} />}
									</button>
								);
							})}
						</>
					)) : <div class="list-empty" role="status">{t("model.none")}</div>}
				</div>
				{!props.forDefault && <button type="button" class="btn ghost" id="manage-providers" ref={manage}
					onKeydown={(event) => {
						if (event.key === "Tab" && event.shiftKey) { event.preventDefault(); search.value?.focus(); }
					}} onClick={() => controller.openSettings()}>{t("model.manage")}</button>}
			</div>
		);
	},
});

export const ThinkingMenu = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		levels: { type: Array as PropType<readonly ThinkingLevel[]>, required: true },
	},
	setup(props) {
		const list = shallowRef<HTMLElement>();
		onMounted(() => {
			(list.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? list.value?.querySelector<HTMLButtonElement>("button"))?.focus();
		});
		const pick = async (level: ThinkingLevel) => {
			const model = props.controller.store.configuration.value?.model;
			if (!model) return;
			await props.controller.session.configure({ model, thinkingLevel: level });
			props.controller.overlays.closeIf("thinking");
		};
		return () => (
			<div class="popover thinking-menu" id="thinking-menu">
				<div class="menu-group" id="thinking-menu-title">{t("thinking.menuTitle")}<small class="setting-hint">{t("thinking.hint")}</small></div>
				<div class="menu-list" role="listbox" aria-labelledby="thinking-menu-title" ref={list}>
					{props.levels.map((level) => (
						<button class="menu-item" type="button" role="option" aria-selected={level === props.controller.store.thinking.value}
							data-level={level} onClick={() => void pick(level).catch(toastError)}>
							<span class="menu-item-name">{t(`thinking.level.${level}`)}</span>
							{level === props.controller.store.thinking.value && <Icon name="check" size={14} />}
						</button>
					))}
				</div>
			</div>
		);
	},
});

/** Row actions for a chat in the drawer; opens stacked above it, anchored to the row's "more" button. */
export const ChatActionsMenu = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		summary: { type: Object as PropType<ChatSummary>, required: true },
		onRename: { type: Function as PropType<() => void>, required: true },
		/** `data-action` to focus on open; used by the Delete key so it lands on remove without running it. */
		focus: { type: String, default: "" },
	},
	setup(props) {
		const menu = shallowRef<HTMLElement>();
		onMounted(() => {
			(menu.value?.querySelector<HTMLElement>(props.focus ? `[data-action="${props.focus}"]` : ".menu-item"))?.focus({ preventScroll: true });
		});
		const ask = (event: MouseEvent, action: "reset" | "remove") => {
			const reset = action === "reset";
			const { controller, summary } = props;
			controller.overlays.confirm(event, {
				subject: summary.title || t("chat.untitled"),
				message: t(reset ? "chat.resetHint" : "chat.deleteHint"),
				action: t(reset ? "chat.reset" : "chat.deleteAll"),
				run: async () => {
					if (reset) {
						await controller.session.with(summary.id, (target) => target.reset(context));
						toast(t("chat.resetDone"));
					} else await controller.requireWorkspace().deleteChat({ id: summary.id }, context);
				},
				onSuccess: () => controller.overlays.closeIf("chat-actions"),
			});
		};
		return () => (
			<div class="popover chat-actions-menu" role="menu" aria-label={`${t("chat.more")}: ${props.summary.title || t("chat.untitled")}`} ref={menu}
				onKeydown={(event) => {
					if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
					event.preventDefault();
					const buttons = [...menu.value!.querySelectorAll<HTMLButtonElement>(".menu-item")];
					const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
					const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
						: (Math.max(0, current) + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
					buttons[next]?.focus();
				}}>
				<button class="menu-item" type="button" role="menuitem" data-action="rename"
					onClick={() => { props.controller.overlays.close(false); props.onRename(); }}>
					<Icon name="compose" size={14} /><span class="menu-item-name">{t("chat.rename")}</span>
				</button>
				<button class="menu-item" type="button" role="menuitem" data-action="reset" aria-haspopup="dialog" onClick={(event) => ask(event, "reset")}>
					<Icon name="refresh" size={14} /><span class="menu-item-name">{t("chat.reset")}</span>
				</button>
				<button class="menu-item danger" type="button" role="menuitem" data-action="remove" aria-haspopup="dialog" onClick={(event) => ask(event, "remove")}>
					<Icon name="trash" size={14} /><span class="menu-item-name">{t("chat.delete")}</span>
				</button>
			</div>
		);
	},
});

export const StopConfirmMenu = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true }, count: { type: Number, required: true },
		confirm: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const cancel = shallowRef<HTMLButtonElement>();
		onMounted(() => cancel.value?.focus({ preventScroll: true }));
		return () => (
			<div class="popover stop-confirm-menu" role="dialog" aria-label={t("composer.stop")}>
				<p>{t("composer.stopQueue", props.count)}</p>
				<div class="stop-confirm-actions">
					<button class="btn small queue-stop-cancel" type="button" ref={cancel} onClick={() => props.controller.overlays.close()}>{t("queue.keepRunning")}</button>
					<button class="btn danger small queue-stop-confirm" type="button" onClick={props.confirm}>{t("composer.stop")}</button>
				</div>
			</div>
		);
	},
});
