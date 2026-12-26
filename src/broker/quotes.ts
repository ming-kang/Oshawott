import { type Language, savedLanguage } from "../lib/language.ts";
import { mailPanel } from "../platform/panel-mail.ts";
import { ext } from "../platform/webext.ts";
import { openPanel } from "./notices.ts";

const QUOTE = "quote";
const TITLES: Record<Language, string> = { "zh-CN": "添加到 Oshawott", en: "Add to Oshawott" };

/** To call as the background starts: a click may be what starts it. */
export function offerQuotes() {
	ext.runtime.onInstalled.addListener(() => void (async () => {
		await ext.contextMenus.removeAll();
		ext.contextMenus.create({ id: QUOTE, title: TITLES[savedLanguage()], contexts: ["selection"] });
	})());
	ext.contextMenus.onClicked.addListener(({ menuItemId, selectionText, frameUrl, pageUrl }, tab) => {
		if (menuItemId !== QUOTE || !selectionText || tab?.windowId === undefined) return;
		void openPanel(tab.windowId);
		void mailPanel(tab.windowId, { quote: { text: selectionText, url: frameUrl ?? pageUrl ?? "" } });
	});
}
