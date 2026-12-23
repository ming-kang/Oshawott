import { ext } from "../platform/webext.ts";
import { accessRequired, missingSiteAccess } from "./site-access.ts";

/** The page's uncaught errors are seen only in its own world; the extension's world never sees them. */
function watchPageErrors(name: string) {
	const send = (message: string) => document.dispatchEvent(new CustomEvent(name, { detail: message }));
	const describe = (value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : String(value));
	addEventListener("error", (event) => send(event.error == null ? event.message : describe(event.error)));
	addEventListener("unhandledrejection", (event) => send(`Unhandled rejection: ${describe(event.reason)}`));
}

const injectable = (func: (...args: any[]) => unknown) => func as (...args: never[]) => unknown;

/** Brings the page script up in the tab's document, or has the one already there connect again. */
export async function injectPage(tabId: number, nextPrefix: () => Promise<string>) {
	const target = { tabId };
	try {
		const [found] = await ext.scripting.executeScript({ target, func: () => "__oshawottPage" in globalThis });
		if (found?.result !== true) {
			const errors = `oshawott-${crypto.randomUUID()}`;
			await Promise.all([
				ext.scripting.executeScript({
					target, args: [tabId, errors, await nextPrefix()],
					func: injectable((tab: number, errors: string, refs: string) => {
						Object.assign(globalThis, { __oshawottTabId: tab, __oshawottErrors: errors, __oshawottRefs: refs });
					}),
				}),
				ext.scripting.executeScript({ target, world: "MAIN", func: injectable(watchPageErrors), args: [errors] })
					.catch((error: unknown) => console.debug("[oshawott broker] page errors", tabId, error)),
			]);
		}
		await ext.scripting.executeScript({ target, files: ["page.js"] });
	} catch (error) {
		if (missingSiteAccess(error)) throw await accessRequired(tabId, error);
		throw error;
	}
}
