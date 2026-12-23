import { defineTool } from "@earendil-works/pi-durable";
import type { Dialog, NativeUnavailable } from "../../contracts/browser.ts";
import type { ToolDetails } from "../../contracts/tool-details.ts";
import { bool, int, obj, opt, str } from "../../lib/chord.ts";
import { withdrawApproval } from "../approvals.ts";
import { BrowserCall, type BrowserToolsOptions, reply } from "./call.ts";
import { ActionResult, receiptOf } from "./receipt.ts";

/** A debugger that just attached reports a dialog already open a moment later. */
const REPORT_MS = 300;

function noDialog(native: boolean, reason: NativeUnavailable | undefined, tabId: number): string {
	if (!native) return "Dialogs are answered through native input, which the user switched off: ask the user to answer it.";
	if (reason === undefined) return `No dialog is open on tab ${tabId}.`;
	if (reason === "unsupported") return "This browser gives extensions no way to answer page dialogs: ask the user to answer it.";
	return "Native input, which answers dialogs, cannot reach this tab now: ask the user to answer it.";
}

const askedBy = ({ type, message }: Dialog) => type === "beforeunload" ? "the question whether to leave the page" : `${type} “${message.slice(0, 120)}”`;

export const dialogTool = (options: BrowserToolsOptions) => defineTool({
	name: "page_dialog",
	description:
		"Answer the JavaScript dialog the target tab's page waits on — a confirm, a prompt, or a question whether to " +
		"leave the page: `accept` true is OK (or Leave), false is Cancel (or Stay); `text` fills a prompt before it is " +
		"accepted. Page action results report a dialog when one opens; until it is answered the page is frozen and the " +
		"other page tools fail. Alerts need no answer: they are accepted at once and reported.",
	parameters: obj({ accept: bool(), text: opt(str({ max: 10_000 })), tabId: opt(int()) }),
	structuredOutputSchema: ActionResult,
	executionMode: "sequential",
	replay: "unsafe",
	cancel: withdrawApproval,
	execute: async ({ accept, text, tabId: named }, api, context) => {
		const call = new BrowserCall(options, api, context);
		const located = await call.locate(named);
		const { tab, note } = located;
		const { tabId } = tab;
		const native = options.nativeInput();
		const { cursor, reason } = await call.browser((browser) => browser.watch({ tabId, native }, context));
		const dialog = await call.browser((browser) => browser.dialog({ tabId, waitMs: REPORT_MS }, context));
		if (!dialog) throw new Error(noDialog(native, reason, tabId));
		const asked = askedBy(dialog);
		const answer = !accept ? "Cancel" : dialog.type === "prompt" && text !== undefined ? `OK with “${text.slice(0, 80)}”` : "OK";
		const park = await call.approve(options.confirmActions(), { tool: "page_dialog", target: `${asked}: ${answer}`, url: tab.url, note });
		if (park) return park;
		await call.browser((browser) => browser.answerDialog({ tabId, accept, text }, context));
		const receipt = await receiptOf(call, located, { cursor });
		const detail = `${accept ? "Accepted" : "Dismissed"} ${asked}.`;
		return {
			output: reply(note, detail, ...(receipt?.lines ?? [])),
			structuredOutput: { ok: true, detail, ...(receipt ? { page: receipt.page } : {}) },
			details: { kind: "page_dialog", dialog, accept } satisfies ToolDetails,
		};
	},
});
