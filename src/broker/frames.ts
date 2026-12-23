import type { Frame } from "../contracts/browser.ts";
import { framePath } from "../lib/frame-path.ts";
import { within } from "../lib/time.ts";
import { ext } from "../platform/webext.ts";
import "../platform/injected.ts";

const ANSWER_MS = 2_000;

type Target = { tabId: number; allFrames?: boolean };

/** `outer` is false for a frame its parent can read: the parent's page script speaks for it. */
const ownState = () => ({ outer: window.frameElement === null, url: location.href, refs: globalThis.__oshawottFrame?.refs });

async function read(target: Target): Promise<Frame[]> {
	const [paths, states] = await Promise.all([
		ext.scripting.executeScript({ target, injectImmediately: true, func: framePath }),
		ext.scripting.executeScript({ target, injectImmediately: true, func: ownState }),
	]);
	const pathOf = new Map(paths.map(({ frameId = 0, result }) => [frameId, result as string | undefined]));
	return states.flatMap(({ frameId = 0, result }) => {
		const path = pathOf.get(frameId);
		const state = result as ReturnType<typeof ownState> | undefined;
		return path !== undefined && state?.outer ? [{ frameId, path, url: state.url, ...(state.refs === undefined ? {} : { refs: state.refs }) }] : [];
	});
}

export async function framesOf(tabId: number, refs?: string): Promise<Frame[]> {
	const answered = (target: Target) => within(ANSWER_MS, read(target), (): Frame[] => []);
	if (refs !== undefined) {
		const top = await answered({ tabId });
		if (top[0]?.refs === refs) return top;
	}
	return answered({ tabId, allFrames: true });
}
