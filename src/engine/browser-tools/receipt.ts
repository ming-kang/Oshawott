import { type Dialog, type Tab, tabEvents } from "../../contracts/browser.ts";
import { type PageChanges, pageChanges } from "../../contracts/page.ts";
import { arr, bool, int, obj, opt, type Static, str } from "../../lib/chord.ts";
import { within } from "../../lib/time.ts";
import { withoutHash } from "../../lib/urls.ts";
import { PAGE_ANSWER_MS } from "../remotes.ts";
import { bindOrigin, recordOpened } from "../target.ts";
import { type LocatedTab, type BrowserCall, originOf, UNANSWERED } from "./call.ts";
import { FRAME_MS, type Frames, PAGE_ONLY } from "./frames.ts";
import { renderReceipt } from "./render.ts";

const Receipt = obj({
	...pageChanges,
	...tabEvents,
	/** The tab's URL changed; `reloaded` when a new document took the page's place, which ends its refs. */
	navigated: bool(),
	reloaded: opt(bool()),
	/** The frame the action was in no longer holds the document that saw it. */
	frameLeft: opt(bool()),
	newTabs: opt(arr(obj({ tabId: int(), url: str(), title: str() }))),
});
export type Receipt = Static<typeof Receipt>;

export const ActionResult = obj({ ok: bool(), detail: opt(str()), value: opt(str()), page: opt(Receipt) });
export type ActionResult = Static<typeof ActionResult>;

interface Before {
	readonly frames?: Frames;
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

/** What changed in the document an action was in and in those around it, innermost first, as one. */
function together(changes: readonly PageChanges[]): Partial<PageChanges> {
	const inOrder = changes.toReversed();
	const appeared = inOrder.flatMap((each) => each.appeared ?? []);
	const appearedMore = inOrder.reduce((sum, each) => sum + (each.appearedMore ?? 0), 0);
	const errors = inOrder.flatMap((each) => each.errors ?? []);
	return { ...changes[0], ...(appeared.length ? { appeared } : {}), ...(appearedMore ? { appearedMore } : {}), ...(errors.length ? { errors } : {}) };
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
		const { receiptId, ref, frames = PAGE_ONLY } = before;
		const elsewhere = originOf(after.url) !== originOf(tab.url);
		const seenBy = ({ frameId }: Frames[0], ref?: string) => call.page({ tabId, frameId }, (page) =>
			call.answer(tabId, PAGE_ANSWER_MS, false, (context) => page.changes({ receiptId: receiptId!, ref }, context))).catch(() => undefined);
		const answers = receiptId === undefined || elsewhere || dialog || before.stalled ? []
			: await Promise.all(frames.map((frame, index) => {
				const seen = seenBy(frame, index === 0 ? ref : undefined);
				return frame.path === "" ? seen : within(FRAME_MS, seen, () => undefined);
			}));
		const answer = answers.at(-1);
		// Only the document that saw the action begin knows its receipt.
		const seen = answers.map((each) => each && "value" in each ? each.value : undefined);
		const reloaded = seen.at(-1) === null || (navigated && !seen.at(-1));
		const page: Receipt = {
			...(reloaded ? { reloaded } : together(seen.filter((each) => each != null))),
			...(seen.length > 1 && !seen[0] && !reloaded ? { frameLeft: true } : {}),
			url: after.url, title: after.title, navigated,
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
