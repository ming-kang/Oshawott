import type { InjectedFrame } from "../platform/injected.ts";
import { ext } from "../platform/webext.ts";
import { accessRequired, missingSiteAccess } from "./site-access.ts";

/** The page's uncaught errors are seen only in its own world; the extension's world never sees them. */
function watchPageErrors(name: string) {
	const send = (message: string) => document.dispatchEvent(new CustomEvent(name, { detail: message }));
	const describe = (value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : String(value));
	addEventListener("error", (event) => send(event.error == null ? event.message : describe(event.error)));
	addEventListener("unhandledrejection", (event) => send(`Unhandled rejection: ${describe(event.reason)}`));
}

/** Brings the page script up in a document of the tab, or has the one already there connect again. */
export async function injectPage({ tabId, frameId }: { tabId: number; frameId: number }, nextPrefix: () => Promise<string>) {
	const target = { tabId, frameIds: [frameId] };
	try {
		const [found] = await ext.scripting.executeScript({ target, func: () => "__oshawottPage" in globalThis });
		if (found?.result !== true) {
			const frame: InjectedFrame = { tabId, frameId, errors: `oshawott-${crypto.randomUUID()}`, refs: await nextPrefix() };
			await Promise.all([
				ext.scripting.executeScript({ target, args: [frame], func: (given: InjectedFrame) => { globalThis.__oshawottFrame = given; } }),
				ext.scripting.executeScript({ target, world: "MAIN", func: watchPageErrors, args: [frame.errors] })
					.catch((error: unknown) => console.debug("[oshawott broker] page errors", tabId, error)),
			]);
		}
		await ext.scripting.executeScript({ target, files: ["page.js"] });
	} catch (error) {
		if (missingSiteAccess(error)) throw await accessRequired(tabId, error);
		throw error;
	}
}
