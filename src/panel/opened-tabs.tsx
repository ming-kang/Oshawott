import { computed, defineComponent, onBeforeUnmount, shallowRef, watch, type PropType } from "vue";
import type { OpenedTab } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { hostOf } from "../lib/urls.ts";
import { Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { showTab } from "./tab.ts";
import { toastError, useAction } from "./ui.ts";

const context = BACKGROUND_CONTEXT;

const OpenedTabsMenu = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		tabs: { type: Array as PropType<readonly OpenedTab[]>, required: true },
	},
	setup({ controller, tabs }) {
		const chat = controller.session.opened;
		const { pending, run } = useAction();
		const closeAll = () => run(async () => {
			await chat.closeTabs({ tabIds: tabs.map(({ tabId }) => tabId) }, context);
			controller.overlays.close();
		});
		return () => (
			<div class="popover opened-tabs-menu" id="opened-tabs-menu" role="dialog" aria-label={t("tabs.opened", tabs.length)}>
				<div class="menu-list">
					{tabs.map(({ tabId, title, url }) => (
						<button class="menu-item" type="button" key={tabId} title={url} onClick={() => {
							controller.overlays.close();
							void showTab(tabId).catch(toastError);
						}}>
							<Icon name="globe" size={14} /><span class="menu-item-name">{title || hostOf(url) || url}</span>
						</button>
					))}
				</div>
				<div class="stop-confirm-actions">
					<button class="btn small" id="close-opened-tabs" type="button" disabled={pending.value} onClick={() => void closeAll()}>{t("tabs.closeAll")}</button>
				</div>
			</div>
		);
	},
});

/** Offers to close the tabs an ended run left open; nothing closes on its own. */
export const OpenedTabs = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup({ controller }) {
		const { session, store, tabs, overlays } = controller;
		const opened = shallowRef<readonly OpenedTab[]>([]);
		const button = shallowRef<HTMLButtonElement>();
		const chat = computed(() => store.busy.value ? undefined : session.chat);
		let ticket = 0;
		const refresh = async () => {
			const mine = ++ticket;
			const found = await chat.value?.openedTabs(context).catch(() => []) ?? [];
			if (mine === ticket) opened.value = found;
		};
		watch(chat, () => { opened.value = []; });
		watch([chat, tabs.current], () => void refresh(), { immediate: true });
		onBeforeUnmount(() => { ticket++; });
		const open = () => overlays.current.value?.id === "opened-tabs" ? overlays.close() : overlays.open({
			id: "opened-tabs", kind: "popover", anchor: button.value!, align: "end", component: OpenedTabsMenu, props: { controller, tabs: opened.value },
		});
		return () => opened.value.length ? (
			<button class="tab-working" id="opened-tabs" type="button" aria-haspopup="dialog" ref={button} onClick={open}>
				<Icon name="tabs" size={13} /><span class="name">{t("tabs.opened", opened.value.length)}</span>
			</button>
		) : null;
	},
});
