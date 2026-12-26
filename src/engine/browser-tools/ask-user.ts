import { defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { permissionTool } from "../permissions.ts";
import { BrowserCall, type BrowserToolsOptions, reply, siteOf } from "./call.ts";
import { tabId } from "./params.ts";

/** The gate asks and waits, so this runs only once the user says it is done. */
export function askUserTool(options: BrowserToolsOptions) {
	return permissionTool(defineTool({
		name: "ask_user",
		description:
			"Hand a page over to the user for a step only they can do there, such as signing in, a verification code, a CAPTCHA or a payment, " +
			"and wait until they say it is done. For a question, end your turn and ask it in your answer instead.",
		parameters: obj({ request: str({ minLength: 1, maxLength: 1_000, description: "What to do, addressed to the user in their language." }), tabId }),
		executionMode: "sequential",
		replay: "safe",
		execute: async (args, api, context) => {
			const { tab, note } = await new BrowserCall(options, api, context).locate(args.tabId);
			return { output: reply(note, `The user says it is done. Tab ${tab.tabId} is now at ${tab.url} (${tab.title}). Take a new snapshot before you go on: earlier refs may be gone.`) };
		},
	}), async ({ request, tabId }, { call }) => {
		const tab = await call.locate(tabId).then((found) => found.tab, () => undefined);
		// The step may well lead to another site, so no place has to stay as it was.
		return { capability: "user:handoff", target: request, site: tab ? siteOf(tab.url) : "", place: "", handoff: tab ? { tabId: tab.tabId } : {} };
	});
}
