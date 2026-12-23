import { computed, defineComponent, onMounted, shallowRef, watch, type PropType } from "vue";
import type { ChatSummary } from "../contracts/chat.ts";
import type { ModelRef, ThinkingLevel } from "../contracts/providers.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { t } from "./i18n/index.ts";
import { sameModel, supportedThinkingLevels } from "./models.ts";
import type { PanelController } from "./controller.ts";
import { providerNotice } from "./provider-utils.ts";
import { Icon } from "./components.tsx";
import { type IconName, toast, toastError, useCombobox } from "./ui.ts";

const context = BACKGROUND_CONTEXT;

export const ModelMenu = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true }, forDefault: Boolean },
	setup(props) {
		const { controller } = props;
		const selected = computed(() => props.forDefault ? controller.store.defaultModel.value ?? undefined : controller.store.model.value);
		const manage = shallowRef<HTMLButtonElement>();
		const query = shallowRef("");
		const search = shallowRef<HTMLInputElement>();
		const groups = computed(() => {
			let index = 0;
			const term = query.value.trim().toLowerCase();
			return controller.store.connected.value
				.map((provider) => ({
					provider,
					models: provider.models
						.filter((model) => !term || `${provider.name} ${model.name} ${model.id}`.toLowerCase().includes(term))
						.map((model) => ({ model, index: index++, ref: { provider: provider.id, modelId: model.id } })),
				}))
				.filter(({ provider, models }) => models.length || (!provider.models.length && provider.name.toLowerCase().includes(term)));
		});
		const options = computed(() => groups.value.flatMap((group) => group.models));
		onMounted(() => {
			search.value?.focus();
			void controller.engine.providers.refreshCatalogs(context).catch(() => {});
		});
		const pick = async (model: ModelRef) => {
			const menu = controller.overlays.current.value;
			if (props.forDefault) await controller.engine.settings.setDefaultConfiguration({ model }, context);
			else await controller.session.configure({ model, thinkingLevel: controller.store.thinkingFor(model) });
			if (menu === controller.overlays.current.value) controller.overlays.closeIf("model");
		};
		const { list, active, navigate } = useCombobox(options, ({ ref }) => void pick(ref).catch(toastError),
			({ ref }) => sameModel(selected.value, ref));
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
						} else navigate(event);
					}} />
				<div class="menu-list" id="model-options" role="listbox" aria-label={t("model.choose")} ref={list}>
					{groups.value.length ? groups.value.map(({ provider, models }) => (
						<>
							<div class="menu-group">{provider.name}
								{!models.length && <div role="status">{providerNotice(provider)}</div>}
							</div>
							{models.map(({ model, index, ref }) => {
								const chosen = sameModel(selected.value, ref);
								return (
									<button class={{ "menu-item": true, active: active.value === index }} id={`model-option-${index}`} type="button" role="option"
										title={model.id} tabindex={-1} aria-selected={chosen} data-provider={provider.id} data-model={model.id}
										onPointermove={() => { active.value = index; }} onClick={() => void pick(ref).catch(toastError)}>
										<span class="menu-item-name">{model.name}</span>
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
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { store, overlays } = props.controller;
		const levels = computed(() => supportedThinkingLevels(store.providers.value, store.model.value));
		watch(() => store.ready.value && levels.value.length > 1, (useful) => { if (!useful) overlays.close(); });
		const list = shallowRef<HTMLElement>();
		onMounted(() => {
			(list.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? list.value?.querySelector<HTMLButtonElement>("button"))?.focus();
		});
		const pick = async (level: ThinkingLevel) => {
			const model = store.configuration.value?.model;
			if (!model) return;
			await props.controller.session.configure({ model, thinkingLevel: level });
			overlays.closeIf("thinking");
		};
		return () => (
			<div class="popover thinking-menu" id="thinking-menu">
				<div class="menu-list" role="listbox" aria-label={t("thinking.menuTitle")} ref={list}>
					{levels.value.map((level) => (
						<button class="menu-item" type="button" role="option" aria-selected={level === store.thinking.value}
							data-level={level} onClick={() => void pick(level).catch(toastError)}>
							<span class="menu-item-name">{level}</span>
							{level === store.thinking.value && <Icon name="check" size={14} />}
						</button>
					))}
				</div>
			</div>
		);
	},
});

export type MenuAction = {
	readonly id: string; readonly icon: IconName; readonly label: string;
	readonly danger?: boolean; readonly checked?: boolean;
	/** Keeps the menu open for the confirmation it asks for. */
	readonly asks?: boolean;
	run(event: MouseEvent): void;
};

export const ActionMenu = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		label: { type: String, required: true }, actions: { type: Array as PropType<readonly MenuAction[]>, required: true },
		focus: { type: String, default: "" },
	},
	setup(props) {
		const menu = shallowRef<HTMLElement>();
		onMounted(() => {
			(menu.value?.querySelector<HTMLElement>(props.focus ? `[data-action="${props.focus}"]` : ".menu-item"))?.focus({ preventScroll: true });
		});
		return () => (
			<div class="popover action-menu" role="menu" aria-label={props.label} ref={menu}
				onKeydown={(event) => {
					if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
					event.preventDefault();
					const buttons = [...menu.value!.querySelectorAll<HTMLButtonElement>(".menu-item")];
					const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
					const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
						: (Math.max(0, current) + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
					buttons[next]?.focus();
				}}>
				{props.actions.map(({ id, icon, label, danger, checked, asks, run }) => (
					<button class={{ "menu-item": true, danger: !!danger }} type="button" data-action={id} aria-haspopup={asks ? "dialog" : undefined}
						role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked}
						onClick={(event) => {
							if (!asks) props.controller.overlays.close();
							run(event);
						}}>
						<Icon name={icon} size={14} /><span class="menu-item-name">{label}</span>
						{checked && <Icon name="check" size={14} />}
					</button>
				))}
			</div>
		);
	},
});

export const ChatActionsMenu = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		chat: { type: Object as PropType<ChatSummary>, required: true },
		onRename: { type: Function as PropType<() => void>, required: true },
		focus: { type: String, default: "" },
	},
	setup(props) {
		const ask = (event: MouseEvent, action: "reset" | "remove") => {
			const reset = action === "reset";
			const { controller, chat } = props;
			const title = chat.title || t("chat.untitled");
			const status = controller.store.chats.value.flatMap(({ versions }) => versions).find(({ id }) => id === chat.current)?.status;
			const queued = controller.session.id === chat.current && controller.store.queue.value.length > 0;
			const working = queued || (status !== undefined && status !== "idle" && status !== "failed");
			controller.overlays.confirm(event, {
				subject: t(!reset ? "deleteTitle" : working ? "chat.resetWorkingTitle" : "chat.resetTitle", title),
				action: t(reset ? "chat.reset" : "delete"),
				run: async () => {
					if (reset) {
						await controller.session.with(chat.current, (target) => target.reset(context));
						toast(t("chat.resetDone"));
					} else await controller.engine.chats.deleteChat({ id: chat.id }, context);
				},
				onSuccess: () => controller.overlays.closeIf("chat-actions"),
			});
		};
		return () => <ActionMenu controller={props.controller} label={`${t("more")}: ${props.chat.title || t("chat.untitled")}`} focus={props.focus} actions={[
			{ id: "rename", icon: "compose", label: t("rename"), run: () => props.onRename() },
			{ id: "reset", icon: "refresh", label: t("chat.reset"), asks: true, run: (event) => ask(event, "reset") },
			{ id: "remove", icon: "trash", label: t("delete"), danger: true, asks: true, run: (event) => ask(event, "remove") },
		]} />;
	},
});

export const StopConfirmMenu = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { store, session, overlays, composer } = props.controller;
		const chat = session.opened;
		const count = store.queue.value.length;
		const menu = shallowRef<HTMLElement>();
		const cancel = shallowRef<HTMLButtonElement>();
		onMounted(() => cancel.value?.focus({ preventScroll: true }));
		watch(() => !store.busy.value || session.chat !== chat || store.queue.value.length !== count, () => {
			const focused = menu.value?.contains(document.activeElement);
			overlays.close(false);
			if (focused) composer.focus({ preventScroll: true });
		});
		return () => (
			<div class="popover stop-confirm-menu" role="dialog" aria-label={t("composer.stop")} ref={menu}>
				<p>{t("composer.stopQueue", count)}</p>
				<div class="stop-confirm-actions">
					<button class="btn small queue-stop-cancel" type="button" ref={cancel} onClick={() => overlays.close()}>{t("queue.keepRunning")}</button>
					<button class="btn danger small queue-stop-confirm" type="button" onClick={() => {
						overlays.close();
						void chat.abort(context).catch(toastError);
					}}>{t("composer.stop")}</button>
				</div>
			</div>
		);
	},
});
