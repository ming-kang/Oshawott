import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from "vue";
import type { ChatStatus, ChatSummary } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { ATTENTION, groupChats, listedChats, type ChatGroupKey } from "./chat-groups.ts";
import { Icon, Logo } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { language, t } from "./i18n/index.ts";
import { ChatActionsMenu } from "./menus.tsx";
import { toast, useAction } from "./ui.ts";

/** Bumped at each midnight so "today/yesterday" groups roll over while the panel stays open. */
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
/** Keep short lists compact until the user requests search. */
const SEARCH_THRESHOLD = 6;
let dayFormat: Intl.DateTimeFormat | undefined;
let timeFormat: Intl.DateTimeFormat | undefined;
const statusLabel = (status: ChatStatus) => status === "idle" ? "" : t(`chat.status.${status}`);

export const ChatsButton = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup({ controller }) {
		const { store } = controller;
		const activity = computed(() => {
			const others = store.chats.value.filter((chat) => chat.id !== store.id.value);
			return ATTENTION.map((status) => ({ status, count: others.filter((chat) => chat.status === status).length }))
				.filter(({ count }) => count);
		});
		// Only announce observed transitions on a healthy connection. Let brief gaps between
		// task-graph and document updates settle, and coalesce simultaneous finishes.
		const ended = new Set<number>();
		let timer: ReturnType<typeof setTimeout> | undefined;
		onBeforeUnmount(() => clearTimeout(timer));
		watch([store.chats, store.loaded, store.reconnecting], ([next, loaded, reconnecting], [previous, wasLoaded, wasReconnecting]) => {
			if (!loaded || !wasLoaded || reconnecting || wasReconnecting) {
				ended.clear();
				clearTimeout(timer);
				timer = undefined;
				return;
			}
			const running = new Set(previous.filter((chat) => chat.status === "running").map((chat) => chat.id));
			for (const chat of next) {
				if (chat.id === store.id.value || chat.status !== "idle") ended.delete(chat.id);
				else if (running.has(chat.id)) ended.add(chat.id);
			}
			if (!ended.size || timer !== undefined) return;
			timer = setTimeout(() => {
				timer = undefined;
				const done = store.chats.value.filter((chat) => ended.has(chat.id) && chat.id !== store.id.value);
				ended.clear();
				if (done.length === 1) toast(t("chat.backgroundDone", done[0]!.title || t("chat.untitled")));
				else if (done.length) toast(t("chat.backgroundCount", done.length));
			}, 800);
		});
		return () => {
			const first = activity.value[0];
			const mark = first?.status === "approval" ? first.count : first?.status === "failed" ? "!" : first?.status === "retrying" ? "↻" : "";
			const label = [t("chat.list"), ...activity.value.map(({ status, count }) => `${statusLabel(status)}: ${count}`)].join(" · ");
			return <button class="icon-btn" id="chats-toggle" type="button" title={label} aria-label={label} ref={controller.chatsButton} onClick={() => controller.openChats()}>
				<Icon name="menu" size={18} />
				{first && <span class="chat-badge" data-status={first.status}>{mark}</span>}
			</button>;
		};
	},
});

const RenameForm = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		summary: { type: Object as PropType<ChatSummary>, required: true },
		onClose: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const draft = shallowRef(props.summary.title);
		const composing = shallowRef(false);
		const { pending, run } = useAction();
		const input = shallowRef<HTMLInputElement>();
		onMounted(() => { input.value?.focus(); input.value?.select(); });
		const save = async () => {
			if (composing.value || pending.value) return;
			await run(async () => {
				const { id, title } = props.summary;
				if (draft.value.trim() !== title) {
					await props.controller.requireWorkspace().renameChat({ id, title: draft.value }, context);
					toast(t("chat.renamed"));
				}
				props.onClose();
			});
			await nextTick();
			input.value?.focus();
		};
		return () => (
			<form class="rename-form" tabindex={-1} aria-label={t("chat.rename")} onKeydown={(event) => {
				if (event.key !== "Escape") return;
				event.stopPropagation();
				if (pending.value || event.isComposing || event.keyCode === 229 || composing.value) return;
				event.preventDefault();
				props.onClose();
			}} onSubmit={(event) => { event.preventDefault(); void save(); }}>
				<input class="input rename-input" type="text" value={draft.value} maxlength={500} ref={input} readonly={pending.value}
					aria-label={`${t("chat.rename")}: ${props.summary.title || t("chat.untitled")}`}
					onInput={(event) => { draft.value = (event.target as HTMLInputElement).value; }}
					onCompositionstart={() => { composing.value = true; }} onCompositionend={() => { composing.value = false; }} />
				<button class="icon-btn small" type="submit" data-action="save" title={t("chat.renameSave")} aria-label={t("chat.renameSave")} disabled={pending.value}><Icon name="check" size={14} /></button>
				<button class="icon-btn small" type="button" data-action="cancel" title={t("chat.renameCancel")} aria-label={t("chat.renameCancel")}
					disabled={pending.value} onClick={props.onClose}><Icon name="x" size={14} /></button>
			</form>
		);
	},
});

export const ChatTitle = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup({ controller }) {
		const { store } = controller;
		const editing = shallowRef(false);
		const button = shallowRef<HTMLButtonElement>();
		const close = () => {
			editing.value = false;
			void nextTick(() => button.value?.focus());
		};
		return () => {
			const chat = store.chats.value.find((item) => item.id === store.id.value);
			const title = store.title.value || t("chat.untitled");
			if (chat && editing.value) return <RenameForm controller={controller} summary={chat} onClose={close} />;
			const label = `${t("chat.rename")}: ${title}`;
			return <h1 class="title" id="title">{chat ? <button type="button" ref={button} title={label} aria-label={label}
				onClick={() => { editing.value = true; }}>{title}</button> : title}</h1>;
		};
	},
});

const ChatRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		summary: { type: Object as PropType<ChatSummary>, required: true }, current: Boolean, approval: Number,
		/** Today's rows show a time, older ones a date; `first` rows carry their group's heading. */
		group: { type: String as PropType<ChatGroupKey>, required: true }, first: Boolean,
		/** The active search text; the matching slice of the title is highlighted. */
		query: { type: String, default: "" },
	},
	setup(props) {
		const renaming = shallowRef(false);
		const row = shallowRef<HTMLElement>();
		const more = shallowRef<HTMLButtonElement>();
		const title = computed(() => props.summary.title || t("chat.untitled"));
		const menuOpen = computed(() => {
			const active = props.controller.overlays.current.value;
			return active?.id === "chat-actions" && active.anchor === more.value;
		});
		const marked = computed(() => {
			const text = title.value;
			const needle = props.query.trim().toLowerCase();
			const index = needle ? text.toLowerCase().indexOf(needle) : -1;
			if (index < 0) return { head: text, match: "", tail: "" };
			return { head: text.slice(0, index), match: text.slice(index, index + needle.length), tail: text.slice(index + needle.length) };
		});
		const focusAction = (action: string) => void nextTick(() => row.value?.querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus({ preventScroll: true }));
		const openMenu = (focus = "") => {
			const overlays = props.controller.overlays;
			const active = overlays.current.value;
			const anchor = more.value;
			if (!anchor) return;
			if (!focus && active?.id === "chat-actions" && active.anchor === anchor) return overlays.close();
			overlays.open({
				id: "chat-actions", kind: "popover", anchor, align: "end", stack: true, component: ChatActionsMenu,
				props: { controller: props.controller, summary: props.summary, onRename: startRename, focus },
			});
		};
		const startRename = () => { renaming.value = true; };
		const closeRename = () => { renaming.value = false; focusAction("select"); };
		return () => {
			const status = statusLabel(props.summary.status);
			const date = new Date(props.summary.updatedAt);
			const format = props.group === "today"
				? timeFormat ??= new Intl.DateTimeFormat(language(), { hour: "2-digit", minute: "2-digit" })
				: dayFormat ??= new Intl.DateTimeFormat(language(), { month: "short", day: "numeric" });
			const when = format.format(date);
			const parts = marked.value;
			return (
				<div class="chat-entry" role="listitem">
					{props.first && <h3 class="chat-group-head">{t(`chat.group.${props.group}`)}</h3>}
					<div class={{ "chat-item": true, editing: renaming.value }} data-id={props.summary.id} ref={row}
						data-current={props.current ? "true" : undefined} data-expanded={menuOpen.value ? "" : undefined}>
						{renaming.value ? (
							<RenameForm controller={props.controller} summary={props.summary} onClose={closeRename} />
						) : (
							<div class="chat-row" onContextmenu={(event) => { event.preventDefault(); openMenu(); }}>
								<button class="chat-select" title={title.value} type="button" data-action="select"
									aria-label={`${title.value}${status ? `, ${status}` : ""}, ${t("chat.lastActive")} ${when}`}
									aria-current={props.current ? "true" : undefined}
									onClick={() => props.approval === undefined ? props.controller.selectChat(props.summary.id) : props.controller.selectVersion(props.approval)}
									onKeydown={(event) => {
										if (event.key === "F2") { event.preventDefault(); startRename(); }
										else if (event.key === "Delete") { event.preventDefault(); openMenu("remove"); }
									}}>
									{status && <span class="chat-status-dot" data-status={props.summary.status} title={status} />}
									<span class="chat-title">{parts.match ? <>{parts.head}<mark>{parts.match}</mark>{parts.tail}</> : parts.head}</span>
								</button>
								{props.approval !== undefined && <button type="button" class="btn small ghost chat-approval" data-action="approval"
									aria-label={`${t("chat.openApproval")}: ${title.value}`} title={t("chat.openApproval")}
									onClick={() => props.controller.selectVersion(props.approval!)}>{t("chat.review")}</button>}
								<span class="chat-trail">
									<time datetime={date.toISOString()} title={`${t("chat.lastActive")}: ${date.toLocaleString(language())}`}>{when}</time>
									<button class="icon-btn small chat-more" type="button" data-action="more" title={t("chat.more")} aria-label={`${t("chat.more")}: ${title.value}`}
										aria-haspopup="menu" aria-expanded={menuOpen.value} ref={more} onClick={() => openMenu()}><Icon name="more" size={16} /></button>
								</span>
							</div>
						)}
					</div>
				</div>
			);
		};
	},
});

export const ChatDrawer = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { store } = props.controller;
		const chats = computed(() => listedChats(store.chats.value));
		const currentGroup = computed(() => store.chats.value.find((chat) => chat.id === store.id.value)?.group);
		// Start after the open version, so repeated reviews can visit every pending sibling.
		const approvals = computed(() => {
			const pending = store.chats.value.filter((chat) => chat.status === "approval");
			const start = pending.findIndex((chat) => chat.id === store.id.value) + 1;
			const targets = new Map<number, number>();
			for (const chat of [...pending.slice(start), ...pending.slice(0, start)]) {
				if (chat.id !== store.id.value && !targets.has(chat.group)) targets.set(chat.group, chat.id);
			}
			return targets;
		});
		const query = shallowRef("");
		const searchable = shallowRef(chats.value.length >= SEARCH_THRESHOLD);
		watch(chats, (items) => { if (items.length >= SEARCH_THRESHOLD) searchable.value = true; });

		// One keyed list for every group, so a row that changes group moves instead of being rebuilt.
		armMidnightTick();
		const entries = computed(() => groupChats(chats.value, (midnightTick.value, Date.now()), { query: query.value, untitled: t("chat.untitled") })
			.flatMap((group) => group.chats.map((summary, index) => ({ summary, group: group.key, first: index === 0 }))));
		const drawer = shallowRef<HTMLElement>();
		const search = shallowRef<HTMLInputElement>();
		watch(entries, async (_next, previous) => {
			const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
			const row = active?.closest<HTMLElement>(".chat-item");
			const id = Number(row?.dataset.id);
			const action = active?.dataset.action ?? (active?.classList.contains("rename-input") ? "rename" : undefined);
			const index = previous.findIndex((entry) => entry.summary.id === id);
			await nextTick();
			if (!drawer.value) return;
			// A keyed move normally preserves focus. If the browser blurred it, restore the same
			// control; if its row disappeared, choose the nearest surviving row instead of body.
			if (document.activeElement !== document.body || !row) return;
			const rows = [...drawer.value!.querySelectorAll<HTMLElement>(".chat-item")];
			const current = rows.find((item) => Number(item.dataset.id) === id);
			const target = current ?? rows[Math.min(Math.max(index, 0), rows.length - 1)];
			const control = action ? target?.querySelector<HTMLElement>(`[data-action="${action}"]`) : undefined;
			(control ?? target?.querySelector<HTMLElement>(".chat-select") ?? search.value ?? drawer.value?.querySelector<HTMLElement>(".panel-head button"))?.focus({ preventScroll: true });
		}, { flush: "pre" });
		return () => (
			<aside class="drawer" id="chat-drawer" role="dialog" aria-modal="true" aria-label={t("chat.list")} ref={drawer}
				onKeydown={(event) => {
					const editable = event.target instanceof HTMLElement && Boolean(event.target.closest("input, textarea, select, [contenteditable='true']"));
					if (editable || event.isComposing) return;
					const find = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey
						|| event.key.toLowerCase() === "f" && (event.ctrlKey || event.metaKey);
					if (!find) return;
					event.preventDefault();
					searchable.value = true;
					void nextTick(() => { search.value?.focus(); search.value?.select(); });
				}}>
				<div class="panel-head"><Logo size={22} /><span class="panel-title">{t("chat.list")}</span>
					<button class="btn small ghost" type="button" onClick={() => props.controller.selectChat(undefined)}><Icon name="plus" size={14} />{t("chat.new")}</button></div>
				{searchable.value && (
					<div class="chat-search"><Icon name="search" size={14} />
						<input type="search" id="chat-search" placeholder={t("chat.search")} aria-label={t("chat.search")} autocomplete="off" spellcheck="false"
							value={query.value} ref={search} onInput={(event) => { query.value = (event.target as HTMLInputElement).value; }}
							onKeydown={(event) => {
								if (event.isComposing || event.keyCode === 229 || event.key !== "Escape" || !query.value) return;
								event.preventDefault();
								event.stopPropagation();
								query.value = "";
							}} />
						{query.value && <button type="button" class="icon-btn small" title={t("chat.clearSearch")} aria-label={t("chat.clearSearch")}
							onClick={() => { query.value = ""; search.value?.focus(); }}><Icon name="x" size={14} /></button>}
					</div>
				)}
				<div class="chat-list">
					{entries.value.length ? <div role="list">{entries.value.map(({ summary, group, first }) => (
						<ChatRow controller={props.controller} summary={summary} current={summary.group === currentGroup.value} approval={approvals.value.get(summary.group)}
							group={group} first={first} query={query.value} key={summary.group} />
					))}</div> : <div class="list-empty" role="status">{t(query.value.trim() ? "chat.noMatch" : "chat.none")}</div>}
				</div>
			</aside>
		);
	},
});
