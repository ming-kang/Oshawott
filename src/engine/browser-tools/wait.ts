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

const Waited = obj({ ok: bool(), detail: str() });

type WaitCheckpoint = { deadline: number; tabId: number };

function expectedOf({ selector, text }: { selector?: string | undefined; text?: string | undefined }): Expected | undefined {
	if (selector !== undefined && text !== undefined) throw new Error("Pass either selector or text, not both.");
	return selector !== undefined ? { selector } : text !== undefined ? { text } : undefined;
}

/** Asks the page in slices, so that a page that reloads meanwhile is asked again. */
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
		"Wait for what comes later: until a visible element matches `selector` or the page shows `text`, or, with neither, just " +
		"for `timeoutMs`. `ok` is false when the time ran out. The page may reload or navigate meanwhile. A long wait suits work " +
		"the page finishes later, such as an export: past ten minutes the page is checked about once a minute, and the user can " +
		"stop the wait.",
	parameters: obj({
		selector: opt(str({ description: "CSS selector, in the top document only." })),
		text: opt(str({ minLength: 1, description: "Anywhere but in frames from other sites." })),
		gone: opt(bool({ description: "Wait until it is no longer there." })),
		timeoutMs: opt(int({ minimum: 0, description: `Default ${DEFAULT_MS}; at most a day.` })),
		tabId,
	}),
	structuredOutputSchema: Waited,
	executionMode: "sequential",
	replay: "safe",
	execute: async ({ tabId: named, timeoutMs: asked = DEFAULT_MS, gone = false, ...condition }, api, context) => {
		const timeoutMs = Math.min(asked, MAX_MS);
		const call = new BrowserCall(options, api, context);
		const parked = api.checkpoint as WaitCheckpoint | undefined;
		const expected = expectedOf(condition);
		const { tab, note } = await call.locate(parked?.tabId ?? named);
		requirePage(tab);
		const { tabId } = tab;
		const deadline = parked?.deadline ?? api.now() + timeoutMs;
		const park = (until: number): ToolPark => ({ kind: "sleep", until: Math.min(until, deadline), checkpoint: { deadline, tabId } satisfies WaitCheckpoint });
		const finish = (ok: boolean, detail: string) => {
			const result = { ok, detail };
			return { output: reply(note, JSON.stringify(result)), structuredOutput: result, details: { kind: "page_wait" as const, ...result } };
		};
		if (!expected) {
			const left = Math.max(0, deadline - api.now());
			if (left > WATCH_MS) return park(deadline);
			await sleep(left, context.abortSignal);
			return finish(true, `Waited ${timeoutMs} ms.`);
		}
		const later = () => park(api.now() + PARKED_POLL_MS);
		try {
			const { ok, detail } = await watchPage(call, tabId, expected, gone, parked ? api.now() : Math.min(deadline, api.now() + WATCH_MS));
			if (!ok && api.now() < deadline) return later();
			if (ok || timeoutMs <= MAX_WAIT_MS) return finish(ok, detail);
			const what = "selector" in expected ? expected.selector : `"${expected.text}"`;
			return finish(false, `${what} ${gone ? "was still there" : "did not appear"} within ${Math.round(timeoutMs / 1000)} s.`);
		} catch (error) {
			if (!parked || context.abortSignal?.aborted || api.now() >= deadline) throw error;
			return later();
		}
	},
});
