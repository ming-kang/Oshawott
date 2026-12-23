import { Browser } from "../contracts/browser.ts";
import type { Principal } from "../contracts/hosts.ts";
import { Page } from "../contracts/page.ts";
import type { Context, Contract, GetOptions, Host, ParamsOf, Reference } from "../lib/chord.ts";

type EngineHost = Host<Principal>;

/** A document of a tab: the page itself is frame 0. */
export interface FrameId {
	readonly tabId: number;
	readonly frameId: number;
}

export const PAGE_ANSWER_MS = 15_000;

async function using<C extends Contract, T>(
	host: EngineHost, Type: C, params: ParamsOf<C>, context: Context, fn: (ref: Reference<C>) => Promise<T>, options?: GetOptions,
): Promise<T> {
	const ref = await host.get(Type, params, context, options);
	try {
		return await fn(ref);
	} finally {
		ref.release();
	}
}

export const withBrowser = <T>(host: EngineHost, context: Context, fn: (browser: Reference<typeof Browser>) => Promise<T>) =>
	using(host, Browser, {}, context, fn);

export async function withPage<T>(host: EngineHost, frame: FrameId, context: Context, fn: (page: Reference<typeof Page>) => Promise<T>): Promise<T> {
	await withBrowser(host, context, (browser) => browser.siteAccess({ tabId: frame.tabId }, context));
	return using(host, Page, frame, context, fn, { readyTimeout: PAGE_ANSWER_MS });
}
