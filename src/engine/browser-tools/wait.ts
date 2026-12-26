import { defineTool, type ToolPark } from "@earendil-works/pi-durable";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { type Expected, MAX_WAIT_MS } from "../../contracts/page.ts";
import { sleep } from "../../lib/time.ts";
import { BrowserCall, type BrowserToolsOptions, reply, requirePage } from "./call.ts";
import { tabId } from "./params.ts";

const DEFAULT_MS = 5_000;
const MAX_MS = 86_400_000;
const WATCH_MS = 600_000;
const PARKED_POLL_MS = 60_000;
const RETRY_MS = 500;

const Waited = obj({ ok: bool(), detail: str(), url: opt(str()), title: opt(str()) });

type WaitCheckpoint = { deadline: number; tabId: number };

type Condition = Expected | { url: string };

function conditionOf({ selector, text, url, gone }: { selector?: string; text?: string; url?: string; gone: boolean }): Condition | undefined {
	if ([selector, text, url].filter((each) => each !== undefined).length > 1) throw new Error("Pass only one of selector, text and url.");
	if (gone && selector === undefined && text === undefined) throw new Error("gone needs selector or text: what should disappear?");
	if (url !== undefined && !/^(\*|[a-z][a-z\d+.-]*:)/i.test(url)) {
		throw new Error(`"${url}" matches no address: url is a whole one, or a pattern where * stands for anything, such as */orders/*.`);
	}
	return selector !== undefined ? { selector } : text !== undefined ? { text } : url !== undefined ? { url } : undefined;
}

function addressTest(wanted: string): (url: string) => boolean {
	if (!wanted.includes("*")) {
		const whole = URL.parse(wanted)?.href ?? wanted;
		return (url) => url === whole;
	}
	const pattern = new RegExp(`^${wanted.split(/\*+/).map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join(".*")}$`, "s");
	return (url) => pattern.test(url);
}

async function watchAddress(call: BrowserCall, tabId: number, wanted: string, until: number): Promise<{ ok: boolean; detail: string }> {
	const { api, context } = call;
	const reached = addressTest(wanted);
	for (;;) {
		const tab = await call.browser((browser) => browser.getTab({ tabId }, context));
		if (!tab) throw new Error(`Tab ${tabId} was closed.`);
		if (reached(tab.url)) return { ok: true, detail: `The tab is at ${wanted}.` };
		const left = until - api.now();
		if (left <= 0) return { ok: false, detail: `The tab did not get to ${wanted}.` };
		await sleep(Math.min(RETRY_MS, left), context.abortSignal);
	}
}

async function watchPage(call: BrowserCall, tabId: number, expected: Expected, gone: boolean, until: number) {
	const { api, context } = call;
	for (let slice = 0; ; slice++) {
		try {
			const timeoutMs = Math.min(Math.max(0, until - api.now()), MAX_WAIT_MS);
			const result = await call.read({ tabId, frameId: 0 }, (page, context) => page.wait({ expected, gone, timeoutMs }, context), timeoutMs);
			if (result.ok || api.now() >= until) return result;
		} catch (error) {
			const closed = await call.browser((browser) => browser.getTab({ tabId }, context)).then((tab) => tab === null, () => true);
			if (slice === 0 || closed || context.abortSignal?.aborted || api.now() >= until) throw error;
			await sleep(RETRY_MS, context.abortSignal);
		}
	}
}

export const waitTool = (options: BrowserToolsOptions) => defineTool({
	name: "page_wait",
	description:
		"Wait for what comes later: until a visible element matches `selector`, the page shows `text`, or the tab's address matches `url`; " +
		"pass one of them, or none to wait just for `timeoutMs`. `ok` is false when the time ran out; the result says where the tab then is. " +
		"The page may reload or navigate meanwhile. A long wait suits work the page finishes later, such as an export: past ten minutes " +
		"the page is checked about once a minute, and the user can stop the wait.",
	parameters: obj({
		selector: opt(str({ description: "CSS selector, in the top document only." })),
		text: opt(str({ minLength: 1, description: "Anywhere but in frames from other sites." })),
		url: opt(str({ minLength: 1, description: "The whole address, or a pattern where * stands for anything, such as */orders/*." })),
		gone: opt(bool({ description: "Wait until the selector or text is no longer there." })),
		timeoutMs: opt(int({ minimum: 0, description: `Milliseconds, default ${DEFAULT_MS}; at most a day.` })),
		tabId,
	}),
	structuredOutputSchema: Waited,
	executionMode: "sequential",
	replay: "safe",
	execute: async ({ tabId: named, timeoutMs: asked = DEFAULT_MS, gone = false, ...condition }, api, context) => {
		const timeoutMs = Math.min(asked, MAX_MS);
		const call = new BrowserCall(options, api, context);
		const parked = api.checkpoint as WaitCheckpoint | undefined;
		const expected = conditionOf({ ...condition, gone });
		const { tab, note } = await call.locate(parked?.tabId ?? named);
		if (!expected || !("url" in expected)) requirePage(tab);
		const { tabId } = tab;
		const deadline = parked?.deadline ?? api.now() + timeoutMs;
		const park = (until: number): ToolPark => ({ kind: "sleep", until: Math.min(until, deadline), checkpoint: { deadline, tabId } satisfies WaitCheckpoint });
		const finish = async (ok: boolean, detail: string) => {
			const now = await call.browser((browser) => browser.getTab({ tabId }, context));
			const result = { ok, detail, ...(now ? { url: now.url, title: now.title } : {}) };
			return { output: reply(note, JSON.stringify(result)), structuredOutput: result, details: { kind: "page_wait" as const, ok, detail } };
		};
		if (!expected) {
			const left = Math.max(0, deadline - api.now());
			if (left > WATCH_MS) return park(deadline);
			await sleep(left, context.abortSignal);
			return finish(true, `Waited ${timeoutMs} ms.`);
		}
		const later = () => park(api.now() + PARKED_POLL_MS);
		try {
			const until = parked ? api.now() : Math.min(deadline, api.now() + WATCH_MS);
			const { ok, detail } = "url" in expected ? await watchAddress(call, tabId, expected.url, until) : await watchPage(call, tabId, expected, gone, until);
			if (!ok && api.now() < deadline) return later();
			if (ok || "url" in expected || timeoutMs <= MAX_WAIT_MS) return await finish(ok, detail);
			const what = "selector" in expected ? expected.selector : `"${expected.text}"`;
			return await finish(false, `${what} ${gone ? "was still there" : "did not appear"} within ${Math.round(timeoutMs / 1000)} s.`);
		} catch (error) {
			if (!parked || context.abortSignal?.aborted || api.now() >= deadline) throw error;
			return later();
		}
	},
});
