import { type Dialog, type Tab, tabEvents } from "../../contracts/browser.ts";
import { pageChanges } from "../../contracts/page.ts";
import { arr, bool, int, obj, opt, type Static, str } from "../../lib/chord.ts";
import { withoutHash } from "../../lib/urls.ts";
import { PAGE_ANSWER_MS } from "../remotes.ts";
import { bindOrigin, recordOpened } from "../target.ts";
import { type LocatedTab, type BrowserCall, originOf, UNANSWERED } from "./call.ts";
import { renderReceipt } from "./render.ts";

const Receipt = obj({
	...pageChanges,
	...tabEvents,
	/** The tab's URL changed; `reloaded` when a new document took the page's place, which ends its refs. */
	navigated: bool(),
	reloaded: opt(bool()),
	newTabs: opt(arr(obj({ tabId: int(), url: str(), title: str() }))),
});
export type Receipt = Static<typeof Receipt>;

export const ActionResult = obj({ ok: bool(), detail: opt(str()), value: opt(str()), page: opt(Receipt) });
export type ActionResult = Static<typeof ActionResult>;

interface Before {
	readonly receiptId?: string;
	readonly ref?: string | undefined;
	readonly tabs?: readonly Tab[] | undefined;
	readonly cursor?: number | undefined;
	readonly dialog?: Dialog | undefined;
	readonly stalled?: boolean;
}

async function newTabs(call: BrowserCall, before: readonly Tab[] | undefined): Promise<Tab[]> {
	if (!before) return [];
	const { context } = call;
	const known = new Set(before.map((tab) => tab.tabId));
	const opened = (await call.browser((browser) => browser.listTabs(context))).filter((tab) => !known.has(tab.tabId));
	if (opened.length) {
		const session = await call.browser((browser) => browser.session(context));
		await call.editTarget((doc) => recordOpened(doc, opened.map(({ tabId }) => ({ tabId, session }))));
	}
	return opened;
}

/** What an action changed. A failure here never fails the action, which already happened. */
export async function receiptOf(call: BrowserCall, { tab, isTarget }: LocatedTab, before: Before): Promise<{ page: Receipt; lines: string[] } | undefined> {
	const { context } = call;
	const { tabId } = tab;
	try {
		const { tab: after, ...events } = await call.browser((browser) => browser.settle({ tabId, cursor: before.cursor }, context));
		const opened = await newTabs(call, before.tabs);
		const navigated = withoutHash(after.url) !== withoutHash(tab.url);
		if (navigated && isTarget) await call.editTarget((doc) => bindOrigin(doc, originOf(after.url)));
		const dialog = events.dialog ?? before.dialog;
		const { receiptId, ref } = before;
		const elsewhere = originOf(after.url) !== originOf(tab.url);
		const answer = receiptId === undefined || elsewhere || dialog || before.stalled ? undefined
			: await call.page(tabId, (page) => call.answer(tabId, PAGE_ANSWER_MS, false, (context) => page.changes({ receiptId, ref }, context)))
				.catch(() => undefined);
		// Only the document that saw the action begin knows its receipt.
		const changes = answer && "value" in answer ? answer.value : undefined;
		const page: Receipt = {
			url: after.url, title: after.title, navigated,
			...(changes === null || (navigated && !changes) ? { reloaded: true } : changes),
			...events,
			...(dialog ? { dialog } : {}),
			...(opened.length ? { newTabs: opened.map(({ tabId, url, title }) => ({ tabId, url, title })) } : {}),
		};
		return { page, lines: [...renderReceipt(page, tab.title), ...(answer && "silent" in answer ? [UNANSWERED] : [])] };
	} catch {
		if (!before.dialog) return undefined;
		const page: Receipt = { url: tab.url, title: tab.title, navigated: false, dialog: before.dialog };
		return { page, lines: renderReceipt(page, tab.title) };
	}
}
