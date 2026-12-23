import { within } from "../lib/time.ts";
import { ext } from "../platform/webext.ts";
import type { Debuggers } from "./cdp.ts";

const EVALUATE_MS = 20_000;
const UNFINISHED = `it did not finish within ${EVALUATE_MS / 1000} s. The page may show a dialog that waits on the user.`;

export type Evaluated = { value?: string; error?: string };

/** What the browsers say of a document that went away while its code ran, as code that navigates makes it. */
const LEFT = /navigated|removed|destroyed|closed|collected|context/i;

/** Sent to the page as source, so it uses nothing from outside itself. */
async function report(run: () => Promise<unknown>): Promise<Evaluated> {
	const plain = (_key: string, each: unknown) => {
		if (each instanceof Element) return each.outerHTML;
		return typeof each === "object" && each !== null && Symbol.iterator in each ? [...each as Iterable<unknown>] : each;
	};
	try {
		const value: string | undefined = JSON.stringify(await run(), plain);
		return value === undefined ? {} : { value };
	} catch (error) {
		return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
	}
}

function evaluateHere(source: string): Promise<Evaluated> | Evaluated {
	try {
		return (0, eval)(source);
	} catch (error) {
		const { name, message } = error as Error;
		return { error: name === "EvalError" ? "this page's security policy forbids running code in it." : `${name}: ${message}` };
	}
}

async function evaluateByScript(tabId: number, source: string): Promise<Evaluated> {
	const [ran] = await ext.scripting.executeScript({ target: { tabId }, world: "MAIN", func: evaluateHere, args: [source] });
	return (ran?.result as Evaluated | null | undefined) ?? {};
}

/** Runs the body of an async function in the page's own world. The debugger, where attached, is not held to the page's security policy. */
export async function evaluateInPage(debuggers: Debuggers, tabId: number, code: string): Promise<Evaluated> {
	const source = `(${report})(async () => {\n${code}\n})`;
	try {
		const ran = debuggers.attached(tabId) ? debuggers.evaluate(tabId, source, EVALUATE_MS + 1_000) : evaluateByScript(tabId, source);
		return await within(EVALUATE_MS, ran, () => ({ error: UNFINISHED }));
	} catch (error) {
		if (LEFT.test(String(error))) return {};
		throw error;
	}
}
