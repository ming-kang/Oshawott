import { defineTool } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { Dialog, NativeUnavailable } from "../../contracts/browser.ts";
import type { ToolDetails } from "../../contracts/tool-details.ts";
import { permissionTool } from "../permissions.ts";
import { BrowserCall, type BrowserToolsOptions, originOf, reply, siteOf } from "./call.ts";
import { tabId } from "./params.ts";
import { ActionResult, receiptOf } from "./receipt.ts";

const ALREADY_OPEN_DIALOG_REPORT_MS = 300;

function noDialog(native: boolean, reason: NativeUnavailable | undefined, tabId: number): string {
	if (!native) return "Dialogs are answered through native input, which the user switched off: ask the user to answer it.";
	if (reason === undefined) return `No dialog is open on tab ${tabId}.`;
	if (reason === "unsupported") return "This browser gives extensions no way to answer page dialogs: ask the user to answer it.";
	return "Native input, which answers dialogs, cannot reach this tab now: ask the user to answer it.";
}

const askedBy = ({ type, message }: Dialog) => type === "beforeunload" ? "the question whether to leave the page" : `${type} “${message.slice(0, 120)}”`;

const answerLabel = (type: Dialog["type"] | undefined, accept: boolean, text?: string) =>
	!accept ? "Cancel" : type === "prompt" && text !== undefined ? `OK with “${text.slice(0, 80)}”` : "OK";

export const dialogTool = (options: BrowserToolsOptions) => permissionTool(defineTool({
	name: "page_dialog",
	description:
		"Answer the confirm, prompt or leave-page question that freezes the tab's page: until then the other page tools fail on " +
		"it. An action's result reports one that opens. Alerts need no answer: they are accepted at once and reported.",
	parameters: obj({
		accept: bool({ description: "true is OK or Leave, false is Cancel or Stay." }),
		text: opt(str({ maxLength: 10_000, description: "What to enter in a prompt." })),
		tabId,
	}),
	structuredOutputSchema: ActionResult,
	executionMode: "sequential",
	replay: "unsafe",
	execute: async ({ accept, text, tabId: named }, api, context) => {
		const call = new BrowserCall(options, api, context);
		const located = await call.locate(named);
		const { tab, note } = located;
		const { tabId } = tab;
		call.claim(tabId);
		const native = options.nativeInput();
		const { cursor, reason } = await call.browser((browser) => browser.watch({ tabId, native }, context));
		const dialog = await call.browser((browser) => browser.dialog({ tabId, waitMs: ALREADY_OPEN_DIALOG_REPORT_MS }, context));
		if (!dialog) throw new Error(noDialog(native, reason, tabId));
		const asked = askedBy(dialog);
		await call.browser((browser) => browser.answerDialog({ tabId, accept, text }, context));
		const receipt = await receiptOf(call, located, { cursor });
		const detail = `${accept ? "Accepted" : "Dismissed"} ${asked}.`;
		return {
			output: reply(note, detail, ...(receipt?.lines ?? [])),
			structuredOutput: { ok: true, detail, ...(receipt ? { page: receipt.page } : {}) },
			details: { kind: "page_dialog", dialog, accept } satisfies ToolDetails,
		};
	},
}), async ({ accept, text, tabId: named }, { call, context }) => {
	const { tab } = await call.locate(named);
	call.claim(tab.tabId);
	const dialog = await call.browser((browser) => browser.dialog({ tabId: tab.tabId, waitMs: ALREADY_OPEN_DIALOG_REPORT_MS }, context)).catch(() => null);
	const label = dialog ? `${askedBy(dialog)}: ${answerLabel(dialog.type, accept, text)}` : `Answer a dialog on ${tab.title || tab.url}: ${answerLabel(undefined, accept, text)}`;
	return { capability: "page:dialog", target: label, site: siteOf(tab.url), place: originOf(tab.url) ?? tab.url };
});
