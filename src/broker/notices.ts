import { mailPanel } from "../platform/panel-mail.ts";
import { ext } from "../platform/webext.ts";

export async function notify({ version, title, message }: { version: number; title: string; message: string }): Promise<void> {
	if (!ext.notifications) return;
	const { id } = await ext.windows.getLastFocused({ windowTypes: ["normal"] });
	await ext.notifications.create(`${id}:${version}`, { type: "basic", iconUrl: ext.runtime.getURL("icons/icon-128.png"), title, message });
}

/** The browser opens a panel only while it handles the click, so this may not wait for anything first. */
export function openPanel(windowId: number): Promise<void> {
	return (ext.sidePanel ? ext.sidePanel.open({ windowId }) : ext.sidebarAction?.open() ?? Promise.resolve()).catch(() => undefined);
}

function noticeClicked(id: string) {
	const [windowId = NaN, version = NaN] = id.split(":").map(Number);
	void openPanel(windowId);
	void ext.windows.update(windowId, { focused: true }).catch(() => undefined);
	void ext.notifications?.clear(id);
	void mailPanel(windowId, { open: version });
}

/** To call as the background starts: a click may be what starts it. */
export function handleNoticeClicks() {
	let listening = false;
	const listen = () => {
		if (listening || !ext.notifications) return;
		listening = true;
		ext.notifications.onClicked.addListener(noticeClicked);
	};
	listen();
	ext.permissions.onAdded.addListener(listen);
}
