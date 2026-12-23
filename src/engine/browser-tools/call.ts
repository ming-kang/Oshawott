import type { MutableModels } from "@earendil-works/pi-ai";
import type { ToolExecutionApi, ToolPark } from "@earendil-works/pi-durable";
import type { Browser, Dialog, Frame, Tab } from "../../contracts/browser.ts";
import type { Principal } from "../../contracts/hosts.ts";
import type { Page } from "../../contracts/page.ts";
import { type Context, type Host, type Reference, withAbortSignal } from "../../lib/chord.ts";
import { within } from "../../lib/time.ts";
import { hostOf, httpOrigin, isFileUrl, isHttpUrl, withoutHash } from "../../lib/urls.ts";
import { approval } from "../approvals.ts";
import { TargetDoc, type TargetState } from "../docs.ts";
import { type FrameId, PAGE_ANSWER_MS, withBrowser, withPage } from "../remotes.ts";
import { bindOrigin } from "../target.ts";

export interface BrowserToolsOptions {
	readonly host: Host<Principal>;
	readonly confirmActions: () => boolean;
	readonly nativeInput: () => boolean;
	readonly models: MutableModels;
}

export type PageRef = Reference<typeof Page>;
type BrowserRef = Reference<typeof Browser>;

export interface LocatedTab {
	readonly tab: Tab;
	/** Whether it is the chat's target tab, whose moves the chat follows. */
	readonly isTarget: boolean;
	/** For the model: the target moved without it. */
	readonly note?: string | undefined;
}

export const UNANSWERED = `The page did not answer within ${PAGE_ANSWER_MS / 1000} s: most likely it shows a dialog (an alert, confirm ` +
	"or prompt) waiting on an answer, or its own scripts are busy. page_dialog answers a dialog or says it cannot; " +
	"otherwise ask the user to look at the tab.";

export const reply = (...parts: (string | undefined)[]) =>
	[{ type: "text" as const, text: parts.filter((part) => part !== undefined).join("\n") }];

/** Durable's `prepareArguments` for arguments that chats from before gave otherwise; anything else is left to validation. */
export const prepared = (prepare: (args: Record<string, unknown>) => object) => (args: unknown) =>
	(typeof args === "object" && args !== null && !Array.isArray(args) ? prepare(args as Record<string, unknown>) : args) as never;

export const originOf = (url: string): string | undefined => httpOrigin(url) ?? (isFileUrl(url) ? withoutHash(url) : undefined);

function siteOf(url: string): string {
	if (!isFileUrl(url)) return hostOf(url) || url;
	const name = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
	try {
		return decodeURIComponent(name) || url;
	} catch {
		return name;
	}
}

export function requirePage(tab: Tab, tools = "Page tools") {
	if (!isHttpUrl(tab.url) && !isFileUrl(tab.url)) {
		throw new Error(`${tools} cannot run on ${tab.url || "this tab"}: only on http, https, and local file pages.`);
	}
}

/** One execution of a browser tool. */
export class BrowserCall {
	readonly api: ToolExecutionApi;
	readonly context: Context;
	readonly #host: Host<Principal>;

	constructor({ host }: BrowserToolsOptions, api: ToolExecutionApi, context: Context) {
		this.#host = host;
		this.api = api;
		this.context = context;
	}

	browser<T>(fn: (browser: BrowserRef) => Promise<T>): Promise<T> {
		return withBrowser(this.#host, this.context, fn);
	}

	page<T>(frame: FrameId, fn: (page: PageRef) => Promise<T>): Promise<T> {
		return withPage(this.#host, frame, this.context, fn);
	}

	frames(tabId: number, refs?: string): Promise<Frame[]> {
		return this.browser(async (browser) => {
			await browser.siteAccess({ tabId }, this.context);
			return browser.frames({ tabId, refs }, this.context);
		});
	}

	target(): Promise<TargetState | undefined> {
		return this.api.snapshot(TargetDoc, this.api.conversationId, this.context);
	}

	editTarget(edit: (doc: TargetState) => void): Promise<void> {
		return this.api.commit(async (tx) => { edit(await tx.doc(TargetDoc, this.api.conversationId)); }, this.context);
	}

	/** The named tab, else the chat's target, else the active tab. */
	async locate(named: number | undefined): Promise<LocatedTab> {
		const bound = await this.target();
		const tabId = named ?? bound?.tabId ?? undefined;
		const tab = tabId === undefined ? null : await this.browser((browser) => browser.getTab({ tabId }, this.context));
		const parked = (this.api.checkpoint as { note?: string } | undefined)?.note;
		if (tab) {
			const isTarget = bound?.tabId === tab.tabId;
			return { tab, isTarget, note: (isTarget ? await this.#followTarget(tab, bound.origin) : undefined) ?? parked };
		}
		if (named !== undefined) throw new Error(`No tab ${named}: tabs_list shows the open ones.`);
		const active = await this.browser((browser) => browser.activeTab(this.context));
		if (!active) throw new Error("No tab to act on: open one, or pass tabId.");
		return { tab: active, isTarget: false, note: parked };
	}

	async #followTarget(tab: Tab, before: string | undefined): Promise<string | undefined> {
		const origin = originOf(tab.url);
		if (origin === undefined || origin === before) return undefined;
		await this.editTarget((doc) => bindOrigin(doc, origin));
		return before === undefined ? undefined
			: `Note: the target tab is now on ${origin} (it was ${before}); the user or the page moved it. Check it is still the page this task is about.`;
	}

	/** `once`: allowing the whole site does not cover it. */
	approve(ask: boolean, { tool, target, url, code, once = false, note }: { tool: string; target: string; url: string; code?: string; once?: boolean; note?: string | undefined }): Promise<ToolPark | undefined> {
		const origin = once ? undefined : httpOrigin(url);
		return approval(this.api, ask, { tool, target, site: siteOf(url), ...(origin ? { origin } : {}), ...(code === undefined ? {} : { code }) }, this.context, note);
	}

	/** What a page call gives within `ms`; it is dropped once that passed, or, with `watchDialog`, once a dialog froze the page. */
	async answer<R>(tabId: number, ms: number, watchDialog: boolean, call: (context: Context) => Promise<R>): Promise<{ value: R } | { dialog: Dialog } | { silent: true }> {
		const lost = new AbortController();
		const context = withAbortSignal(AbortSignal.any([lost.signal, ...(this.context.abortSignal ? [this.context.abortSignal] : [])]), this.context);
		const never = new Promise<never>(() => {});
		const answered = call(context).then((value) => ({ value }));
		const frozen = watchDialog ? withBrowser(this.#host, context, (browser) => browser.dialog({ tabId, waitMs: ms }, context))
			.then((dialog) => dialog ? { dialog } : never, () => never) : never;
		try {
			return await within(ms, Promise.race([answered, frozen]), () => ({ silent: true as const }));
		} finally {
			lost.abort();
		}
	}

	async read<T>(frame: FrameId, fn: (page: PageRef, context: Context) => Promise<T>, busyMs = 0): Promise<T> {
		const answer = await this.page(frame, (page) => this.answer(frame.tabId, PAGE_ANSWER_MS + busyMs, false, (context) => fn(page, context)));
		if ("value" in answer) return answer.value;
		throw new Error(UNANSWERED);
	}
}
