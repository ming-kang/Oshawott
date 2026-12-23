import { defineComponent, onBeforeUnmount, onMounted, type PropType } from "vue";
import { ApprovalBar } from "./approvals.tsx";
import { ChatsButton, ChatTitle } from "./chats.tsx";
import { Composer } from "./composer.tsx";
import type { PanelController } from "./controller.ts";
import { Icon } from "./components.tsx";
import { MessageQueue } from "./queue.tsx";
import { OverlayHost } from "./overlay-host.tsx";
import { Transcript } from "./transcript.tsx";
import { t } from "./i18n/index.ts";

export const PanelApp = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const { store, session, composer, scroll } = controller;
		const { dock } = composer;
		scroll.useInSetup();
		const typeToFocus = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || controller.overlays.current.value) return;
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
					<ChatsButton controller={controller} />
					<ChatTitle controller={controller} key={session.id} />
					<button class="icon-btn" id="new-chat" type="button" title={t("chat.new")} aria-label={t("chat.new")} hidden={session.status === "new"}
						onClick={() => { void controller.selectChat(undefined); }}><Icon name="plus" size={18} /></button>
					<button class="icon-btn" id="files-toggle" type="button" title={t("files.title")} aria-label={t("files.title")} hidden={session.status === "new"}
						disabled={!controller.session.chat} ref={controller.filesButton} onClick={() => controller.openFiles()}><Icon name="folder" size={18} /></button>
					<button class="icon-btn" id="settings-toggle" type="button" title={t("settings.title")} aria-label={t("settings.title")} ref={controller.settingsButton} onClick={() => controller.openSettings()}><Icon name="sliders" size={18} /></button>
				</header>
				<main class="main">
					{store.reconnecting.value && <div class="banner" role="status"><span class="spinner" />{t("reconnecting")}</div>}
					<div class="scroller" id="scroller" ref={scroll.scroller} onScroll={scroll.onScroll}>
						<Transcript controller={controller} key={store.conversationKey.value} />
					</div>
					<button class="jump" type="button" hidden={!scroll.jump.value} title={t("jump")} aria-label={t("jump")} onClick={() => scroll.toBottom(true)}><Icon name="down" size={16} /></button>
				</main>
				<footer class="composer-wrap" ref={dock}>
					<ApprovalBar controller={controller} /><MessageQueue controller={controller} /><Composer controller={controller} />
				</footer>
				<OverlayHost overlays={controller.overlays} />
			</>
		);
	},
});
