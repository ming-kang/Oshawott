import { obj, str } from "@earendil-works/pi-schema";
import { actionTool } from "./action.ts";
import type { BrowserToolsOptions } from "./call.ts";
import { tabId } from "./params.ts";

const BUSY_MS = 20_000;
const MAX_VALUE = 30_000;

function returned(value: string | undefined): string {
	if (value === undefined) return "The code ran and returned nothing.";
	return value.length <= MAX_VALUE ? value : `${value.slice(0, MAX_VALUE)}\n…cut here, at ${MAX_VALUE} of ${value.length} characters: return less.`;
}

export const evaluateTool = (options: BrowserToolsOptions) => actionTool(options, {
	name: "page_evaluate",
	capability: "page:code",
	description:
		"Run JavaScript in the page itself, for what the other page tools cannot do: read state the page does not show, call its " +
		"own functions, work a widget that takes neither clicks nor keys. The user is shown the code and asked each time, so " +
		"prefer the other tools, and keep the code short and readable.",
	parameters: obj({
		code: str({ minLength: 1, maxLength: 20_000, description: "The body of an async function. What it returns comes back as JSON, elements as their HTML." }),
		tabId,
	}),
	plan: ({ code }, call) => ({
		code,
		busyMs: BUSY_MS,
		start: async (page, { receiptId }, context, tabId) => {
			await page.begin({ receiptId }, context);
			const { value, error } = await call.browser((browser) => browser.evaluate({ tabId, code }, context));
			if (error !== undefined) throw new Error(`The code failed: ${error}`);
			return { done: { detail: returned(value) } };
		},
	}),
});
