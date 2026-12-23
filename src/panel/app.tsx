import { computed, defineComponent, onBeforeUnmount, onMounted, type PropType, watch } from "vue";
import { ApprovalBar } from "./approvals.tsx";
import { ATTENTION } from "./chat-groups.ts";
import { ChatsButton, ChatTitle } from "./chats.tsx";
import { Composer } from "./composer.tsx";
import type { PanelController, PanelView } from "./controller.ts";
import { Icon } from "./components.tsx";
import { MessageQueue } from "./queue.tsx";
import { OverlayHost } from "./overlay-host.tsx";
import { Transcript } from "./transcript.tsx";
import { t } from "./i18n/index.ts";
import { WorkspaceView } from "./workspace/view.tsx";

const VIEWS: readonly PanelView[] = ["chat", "workspace"];

const ViewTabs = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup({ controller }) {
		const { store, workspace, view } = controller;
		const attention = computed(() => ATTENTION.find((status) => store.chats.value.some((chat) => chat.versions.some((version) => version.status === status))));
		return () => (
			<div class="view-tabs" role="tablist">
				{VIEWS.map((name, index) => {
					const selected = view.value === name;
					const status = name === "chat" && !selected ? attention.value : undefined;
					return (
						<button type="button" role="tab" id={`${name}-tab`} aria-selected={selected} aria-controls={`${name}-view`} tabindex={selected ? 0 : -1}
							onClick={() => controller.showView(name)}
							onKeydown={(event) => {
								if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
								event.preventDefault();
								controller.showView(VIEWS[1 - index]!);
								(event.currentTarget as HTMLElement).parentElement!.querySelectorAll<HTMLElement>("[role=tab]")[1 - index]!.focus();
							}}>
							{t(`view.${name}`)}
							{status && <span class="chat-status-dot" data-status={status} title={t(`chat.status.${status}`)} />}
							{name === "workspace" && !selected && workspace.uploads.progress.value && <span class="spinner" />}
						</button>
					);
				})}
			</div>
		);
	},
});

export const PanelApp = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const { store, session, composer, scroll, view } = controller;
		const { dock } = composer;
		scroll.useInSetup();
		watch(view, (name) => { document.body.dataset.view = name; }, { immediate: true });
		const typeToFocus = (event: KeyboardEvent) => {
			if (view.value !== "chat" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || controller.overlays.current.value) return;
			const printable = (event.key.length === 1 && event.key !== " ") || event.key === "Process";
			if (!printable || (event.target as Element | null)?.closest?.("input, textarea, select, button, a, summary, [contenteditable], [tabindex]")) return;
			composer.focus({ preventScroll: true });
		};
		const dockHeight = new ResizeObserver(([entry]) => {
			document.documentElement.style.setProperty("--dock-height", `${entry!.borderBoxSize[0]!.blockSize}px`);
		});
		onMounted(() => {
			document.addEventListener("keydown", typeToFocus);
			dockHeight.observe(dock.value!);
		});
		onBeforeUnmount(() => {
			document.removeEventListener("keydown", typeToFocus);
			dockHeight.disconnect();
		});
		return () => (
			<>
				<header class="topbar">
					<ViewTabs controller={controller} />
					<button class="icon-btn" id="settings-toggle" type="button" title={t("settings.title")} aria-label={t("settings.title")} ref={controller.settingsButton} onClick={() => controller.openSettings()}><Icon name="sliders" size={18} /></button>
				</header>
				<div class="views">
					{store.reconnecting.value && <div class="banner" role="status"><span class="spinner" />{t("reconnecting")}</div>}
					<section class="view chat-view" id="chat-view" role="tabpanel" aria-labelledby="chat-tab" inert={view.value !== "chat"}>
						<div class="viewbar">
							<ChatsButton controller={controller} />
							<ChatTitle controller={controller} key={session.id} />
							<button class="icon-btn" id="new-chat" type="button" title={t("chat.new")} aria-label={t("chat.new")} hidden={session.status === "new"}
								onClick={() => { void controller.selectChat(undefined); }}><Icon name="plus" size={18} /></button>
						</div>
						<main class="main">
							<div class="scroller" id="scroller" ref={scroll.scroller} onScroll={scroll.onScroll}>
								<Transcript controller={controller} key={store.conversationKey.value} />
							</div>
							<button class="jump" type="button" hidden={!scroll.jump.value} title={t("jump")} aria-label={t("jump")} onClick={() => scroll.toBottom(true)}><Icon name="down" size={16} /></button>
						</main>
						<footer class="composer-wrap" ref={dock}>
							<ApprovalBar controller={controller} /><MessageQueue controller={controller} /><Composer controller={controller} />
						</footer>
					</section>
					<section class="view" id="workspace-view" role="tabpanel" aria-labelledby="workspace-tab" inert={view.value !== "workspace"}>
						<WorkspaceView controller={controller} />
					</section>
				</div>
				<OverlayHost overlays={controller.overlays} />
			</>
		);
	},
});
