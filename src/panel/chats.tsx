import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, shallowRef, watch, watchEffect, type PropType } from "vue";
import type { ChatStatus, ChatSummary } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { nextApprovalVersion, ATTENTION, groupChats } from "./chat-groups.ts";
import { Icon, NameForm } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { toast, useCombobox } from "./ui.ts";

const midnightTick = shallowRef(Date.now());
let midnightTimer: ReturnType<typeof setTimeout> | undefined;
function armMidnightTick() {
	if (midnightTimer !== undefined) return;
	const now = new Date();
	const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
	midnightTimer = setTimeout(() => {
		midnightTimer = undefined;
		midnightTick.value = Date.now();
		armMidnightTick();
	}, next.getTime() - now.getTime());
}

const context = BACKGROUND_CONTEXT;
const statusLabel = (status: ChatStatus) => status === "idle" ? "" : t(`chat.status.${status}`);

export function useChatActivity({ store, session, view }: PanelController) {
	const versions = computed(() => store.chats.value.flatMap(({ title, versions }) => versions.map(({ id, status }) => ({ id, status, title }))));
	const ended = new Set<number>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	onBeforeUnmount(() => clearTimeout(timer));
	watch([versions, () => session.loaded, store.reconnecting], ([next, loaded, reconnecting], [previous, wasLoaded, wasReconnecting]) => {
		if (!loaded || !wasLoaded || reconnecting || wasReconnecting) {
			ended.clear();
			clearTimeout(timer);
			timer = undefined;
			return;
		}
		const running = new Set(previous.filter((version) => version.status === "running").map((version) => version.id));
		for (const { id, status } of next) {
			if (id === session.id || status !== "idle") ended.delete(id);
			else if (running.has(id)) ended.add(id);
		}
		if (!ended.size || timer !== undefined) return;
		timer = setTimeout(() => {
			timer = undefined;
			const done = versions.value.filter((version) => ended.has(version.id) && version.id !== session.id);
			ended.clear();
			if (done.length === 1) toast(t("chat.backgroundDone", done[0]!.title || t("chat.untitled")));
			else if (done.length) toast(t("chat.backgroundCount", done.length));
		}, 800);
	});
	return computed(() => {
		const unseen = versions.value.filter((version) => view.value !== "chat" || version.id !== session.id);
		return ATTENTION.map((status) => ({ status, label: statusLabel(status), count: unseen.filter((version) => version.status === status).length }))
			.filter(({ count }) => count);
	});
}

/** Tells the Engine what the user has seen, which takes it off the toolbar icon. */
export function useSeen({ store, session, view }: PanelController) {
	const visible = shallowRef(!document.hidden);
	const update = () => { visible.value = !document.hidden; };
	document.addEventListener("visibilitychange", update);
	onBeforeUnmount(() => document.removeEventListener("visibilitychange", update));
	const news = computed(() => store.chat.value?.versions.some((version) => version.news !== undefined) ?? false);
	watchEffect(() => {
		if (!news.value || !visible.value || view.value !== "chat" || session.id === undefined || store.reconnecting.value) return;
		void session.engine?.chats.seen({ version: session.id }, context).catch(() => {});
	});
}

const RenameForm = ({ controller, chat, done }: { controller: PanelController; chat: ChatSummary; done: () => void }) => (
	<NameForm name={chat.title} label={`${t("rename")}: ${chat.title || t("chat.untitled")}`} maxlength={500} onClose={done}
		save={(title) => controller.engine.chats.renameChat({ id: chat.id, title }, context)} />
);

const ChatRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		chat: { type: Object as PropType<ChatSummary>, required: true }, status: { type: String as PropType<ChatStatus>, required: true },
		current: Boolean, approval: Number, optionIndex: { type: Number, required: true }, query: { type: String, default: "" },
		active: Boolean, expanded: Boolean, renaming: Boolean,
		onHover: { type: Function as PropType<() => void>, required: true },
		onToggleActions: { type: Function as PropType<() => void>, required: true },
		onCloseActions: { type: Function as PropType<() => void>, required: true },
		onStartRename: { type: Function as PropType<() => void>, required: true },
		onCloseRename: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const row = shallowRef<HTMLElement>();
		const title = computed(() => props.chat.title || t("chat.untitled"));
		const marked = computed(() => {
			const text = title.value;
			const needle = props.query.trim().toLowerCase();
			const index = needle ? text.toLowerCase().indexOf(needle) : -1;
			if (index < 0) return { head: text, match: "", tail: "" };
			return { head: text.slice(0, index), match: text.slice(index, index + needle.length), tail: text.slice(index + needle.length) };
		});
		const ask = (event: Event, action: "reset" | "remove") => {
			const reset = action === "reset";
			const { controller, chat } = props;
			const status = controller.store.chats.value.flatMap(({ versions }) => versions).find(({ id }) => id === chat.current)?.status;
			const queued = controller.session.id === chat.current && controller.store.queue.value.length > 0;
			const working = queued || (status !== undefined && status !== "idle" && status !== "failed");
			controller.overlays.confirm(event, {
				subject: t(!reset ? "deleteTitle" : working ? "chat.resetWorkingTitle" : "chat.resetTitle", title.value),
				action: t(reset ? "chat.reset" : "delete"),
				run: async () => {
					if (reset) {
						await controller.session.with(chat.current, (target) => target.reset(context));
						toast(t("chat.resetDone"));
					} else await controller.engine.chats.deleteChat({ id: chat.id }, context);
				},
				onSuccess: () => props.onCloseActions(),
				onCancel: () => props.onCloseActions(),
			});
		};
		return () => {
			const done = props.status === "idle" && props.chat.versions.some((version) => version.news === "done");
			const status = done ? t("chat.status.done") : statusLabel(props.status);
			const parts = marked.value;
			return (
				<div class={{ "chat-item": true, editing: props.renaming, active: props.active }} data-id={props.chat.id} ref={row}
					data-current={props.current ? "true" : undefined} data-expanded={props.expanded ? "" : undefined}
					onPointermove={() => props.onHover()}
					onKeydown={(event) => {
						if (event.key !== "Escape" || !props.expanded || (event.target instanceof HTMLElement && event.target.closest(".chat-inline-actions"))) return;
						event.preventDefault();
						event.stopPropagation();
						props.onCloseActions();
					}}>
					{props.renaming ? (
						<RenameForm controller={props.controller} chat={props.chat} done={props.onCloseRename} />
					) : (
						<>
							<div class="chat-row" onContextmenu={(event) => { event.preventDefault(); props.onToggleActions(); }}>
								<button class={{ "chat-select": true, active: props.active }} id={`chat-option-${props.optionIndex}`} role="option" type="button" data-action="select"
									title={title.value} aria-selected={props.current} aria-label={`${title.value}${status ? `, ${status}` : ""}`}
									aria-current={props.current ? "true" : undefined}
									onClick={() => props.approval === undefined ? props.controller.selectChat(props.chat.current) : props.controller.selectVersion(props.approval)}
									onKeydown={(event) => {
										if (event.key === "F2") { event.preventDefault(); props.onStartRename(); }
										else if (event.key === "Delete") { event.preventDefault(); ask(event, "remove"); }
									}}>
									{status && <span class="chat-status-dot" data-status={done ? "done" : props.status} title={status} />}
									<span class="chat-title">{parts.match ? <>{parts.head}<mark>{parts.match}</mark>{parts.tail}</> : parts.head}</span>
								</button>
								<button class="icon-btn small chat-more" type="button" data-action="more" title={t("more")} aria-label={`${t("more")}: ${title.value}`}
									aria-expanded={props.expanded} onClick={() => props.onToggleActions()}><Icon name="more" size={16} /></button>
							</div>
							{props.expanded && (
								<div class="chat-inline-actions" role="group" aria-label={`${t("more")}: ${title.value}`}
									onKeydown={(event) => {
										if (event.key === "Escape") {
											event.preventDefault();
											event.stopPropagation();
											props.onCloseActions();
											return;
										}
										if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
										event.preventDefault();
										const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button")];
										const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
										buttons[(index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
									}}>
									<button class="btn small ghost" type="button" data-action="rename" onClick={() => props.onStartRename()}><Icon name="compose" size={13} />{t("rename")}</button>
									<button class="btn small ghost" type="button" data-action="reset" onClick={(event) => ask(event, "reset")}><Icon name="refresh" size={13} />{t("chat.reset")}</button>
									<button class="btn small ghost" type="button" data-action="remove" onClick={(event) => ask(event, "remove")}><Icon name="trash" size={13} />{t("delete")}</button>
								</div>
							)}
						</>
					)}
				</div>
			);
		};
	},
});

type MenuTarget = { kind: "new" } | { kind: "chat"; chat: ChatSummary; approval: number | undefined };

export const ChatMenu = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const { store, session } = controller;
		const query = shallowRef("");
		const expandedId = shallowRef<number>();
		const renamingId = shallowRef<number>();
		const search = shallowRef<HTMLInputElement>();

		armMidnightTick();
		const model = computed(() => {
			let index = 1;
			const groups = groupChats(store.chats.value, (midnightTick.value, Date.now()), { query: query.value, untitled: t("chat.untitled") })
				.map((group) => ({
					key: group.key,
					items: group.items.map(({ chat, status }) => ({ chat, status, approval: nextApprovalVersion(chat, session.id), optionIndex: index++ })),
				}));
			const options: MenuTarget[] = [{ kind: "new" }, ...groups.flatMap(({ items }) => items.map(({ chat, approval }) => ({ kind: "chat" as const, chat, approval })))];
			return { groups, options };
		});

		const focusSearch = () => void nextTick(() => search.value?.focus({ preventScroll: true }));
		const pick = (target: MenuTarget) => {
			if (target.kind === "new") void controller.selectChat(undefined);
			else if (target.approval === undefined) void controller.selectChat(target.chat.current);
			else void controller.selectVersion(target.approval);
		};
		const { list, active, navigate, activate } = useCombobox(
			computed(() => model.value.options),
			pick,
			(target) => target.kind === "chat" && target.chat.id === store.chat.value?.id,
		);
		watch(query, (text) => {
			if (text.trim()) activate(model.value.options.some((item) => item.kind === "chat") ? 1 : 0);
			else activate(model.value.options.findIndex((item) => item.kind === "chat" && item.chat.id === store.chat.value?.id));
		}, { flush: "post" });

		watch(model, ({ groups }) => {
			const ids = new Set(groups.flatMap(({ items }) => items.map(({ chat }) => chat.id)));
			let dropped = false;
			if (renamingId.value !== undefined && !ids.has(renamingId.value)) { renamingId.value = undefined; dropped = true; }
			if (expandedId.value !== undefined && !ids.has(expandedId.value)) { expandedId.value = undefined; dropped = true; }
			if (dropped) focusSearch();
		}, { flush: "post" });

		const closeActions = () => { expandedId.value = undefined; focusSearch(); };
		const closeRename = () => { renamingId.value = undefined; focusSearch(); };
		const startRename = (id: number) => { expandedId.value = undefined; renamingId.value = id; };
		const toggleActions = (id: number) => {
			expandedId.value = expandedId.value === id ? undefined : id;
			if (expandedId.value !== undefined) renamingId.value = undefined;
		};
		onMounted(() => search.value?.focus({ preventScroll: true }));

		return () => (
			<div class="popover chat-menu" id="chat-menu" aria-label={t("chat.list")}>
				<label class="menu-search"><Icon name="search" size={14} /><input type="search" id="chat-search" placeholder={t("chat.search")} aria-label={t("chat.search")}
					autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="chat-options"
					aria-activedescendant={`chat-option-${active.value}`}
					value={query.value} ref={search}
					onInput={(event) => { query.value = (event.target as HTMLInputElement).value; }}
					onKeydown={(event) => {
						if (event.isComposing || event.keyCode === 229) return;
						if (event.key === "F2" || (event.key === "F10" && event.shiftKey)) {
							const target = model.value.options[active.value];
							if (target?.kind !== "chat") return;
							event.preventDefault();
							if (event.key === "F2") startRename(target.chat.id);
							else {
								expandedId.value = target.chat.id;
								void nextTick(() => list.value?.querySelector<HTMLElement>(".chat-inline-actions [data-action=rename]")?.focus({ preventScroll: true }));
							}
							return;
						}
						navigate(event);
					}} /></label>
				<div class="menu-list chat-list" id="chat-options" role="listbox" aria-label={t("chat.list")} ref={list}>
					<button type="button" class={{ "menu-item": true, active: active.value === 0 }} id="chat-option-0" role="option"
						aria-selected={!store.chat.value} onPointermove={() => { active.value = 0; }} onClick={() => void controller.selectChat(undefined)}>
						<Icon name="plus" size={14} /><span class="menu-item-name">{t("chat.new")}</span>
					</button>
					{model.value.groups.map(({ key, items }) => (
						<>
							<div class="menu-group chat-group-head" key={`head-${key}`}>{t(`chat.group.${key}`)}</div>
							{items.map(({ chat, status, approval, optionIndex }) => (
								<ChatRow controller={controller} chat={chat} status={status} current={chat.id === store.chat.value?.id}
									approval={approval} optionIndex={optionIndex} query={query.value} key={chat.id}
									active={active.value === optionIndex} expanded={expandedId.value === chat.id} renaming={renamingId.value === chat.id}
									onHover={() => { active.value = optionIndex; }} onToggleActions={() => toggleActions(chat.id)}
									onCloseActions={closeActions} onStartRename={() => startRename(chat.id)} onCloseRename={closeRename} />
							))}
						</>
					))}
					{!model.value.groups.length && <div class="list-empty" role="status">{t(query.value.trim() ? "chat.noMatch" : "chat.none")}</div>}
				</div>
			</div>
		);
	},
});
