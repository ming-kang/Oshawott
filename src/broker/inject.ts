import { ext } from "../platform/webext.ts";
import { accessRequired, missingSiteAccess } from "./site-access.ts";

/** The page's uncaught errors are seen only in its own world; the extension's world never sees them. */
function watchPageErrors(name: string) {
	const send = (message: string) => document.dispatchEvent(new CustomEvent(name, { detail: message }));
	const describe = (value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : String(value));
	addEventListener("error", (event) => send(event.error == null ? event.message : describe(event.error)));
	addEventListener("unhandledrejection", (event) => send(`Unhandled rejection: ${describe(event.reason)}`));
}

export async function injectPage(tabId: number) {
	try {
		const errors = `oshawott-${crypto.randomUUID()}`;
		const [first] = await ext.scripting.executeScript({
			target: { tabId },
			func: ((id: number, name: string) => {
				const page = globalThis as { __oshawottTabId?: number; __oshawottErrors?: string };
				page.__oshawottTabId = id;
				if (page.__oshawottErrors) return false;
				page.__oshawottErrors = name;
				return true;
			}) as (...args: never[]) => unknown,
			args: [tabId, errors],
		});
		await Promise.all([
			first?.result === true && ext.scripting.executeScript({ target: { tabId }, world: "MAIN", func: watchPageErrors as (...args: never[]) => unknown, args: [errors] })
				.catch((error: unknown) => console.debug("[oshawott broker] page errors", tabId, error)),
			ext.scripting.executeScript({ target: { tabId }, files: ["page.js"] }),
		]);
	} catch (error) {
		if (missingSiteAccess(error)) throw await accessRequired(tabId, error);
		throw error;
	}
}
