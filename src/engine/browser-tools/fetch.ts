import { defineTool } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { int, map, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { PageRequest } from "../../contracts/page.ts";
import { httpOrigin } from "../../lib/urls.ts";
import { permissionTool } from "../permissions.ts";
import { Fetched, fetched, MAX_FETCH_CHARS } from "../fetched.ts";
import { chatFiles } from "../workspace/chat-files.ts";
import { BrowserCall, type BrowserToolsOptions, prepared, requirePage } from "./call.ts";
import { tabId } from "./params.ts";

const ANSWER_MS = 120_000;
const MAX_REQUEST_CHARS = 100_000;
const METHOD_OVERRIDE = /^x-(http-)?method(-override)?$/i;
const OUTCOME_UNKNOWN = "The site may have carried the request out all the same: look before sending it again.";

function requestOf(tabUrl: string, { url: given, method = "GET", headers, body }: { url: string; method?: PageRequest["method"]; headers?: Record<string, string>; body?: string }): PageRequest {
	const origin = httpOrigin(tabUrl);
	if (origin === undefined) throw new Error("page_fetch works only on http and https pages.");
	// A path counts from the site's root: the page's own URL can change while the user is being asked.
	const url = URL.parse(given, origin);
	if (url?.origin !== origin) throw new Error(`page_fetch reaches only the site open in the tab, ${origin}: open a page of the other site first, or use fetch for what needs no login.`);
	if (body !== undefined && method !== "POST") throw new Error("Only a POST takes a body.");
	const overriding = Object.keys(headers ?? {}).find((name) => METHOD_OVERRIDE.test(name));
	if (overriding) throw new Error(`The header ${overriding} is not allowed: page_fetch sends only GET, HEAD and POST.`);
	url.hash = "";
	return { origin, url: url.href, method, ...(headers ? { headers } : {}), ...(body === undefined ? {} : { body }) };
}

function sentWith({ headers = {}, body }: PageRequest): string | undefined {
	const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\n");
	return [lines, body].filter(Boolean).join("\n\n") || undefined;
}

export const fetchTool = (options: BrowserToolsOptions) => permissionTool(defineTool({
	name: "page_fetch",
	description:
		"Request a URL of the site open in the tab, signed in as the user is there. Use it to read many pages of an API the site " +
		"itself calls (an action's result lists such requests), or to save a file that needs the login. To change something on the " +
		"site, use the other page tools instead. Reads run without asking; POST follows the page-action confirmation setting. " +
		"Keep what it returns on this site: never pass it to another site in a URL or request unless the user asks. Results are as from fetch.",
	parameters: obj({
		url: str({ description: "On the tab's own site: a whole URL, or a path from the site's root, such as /api/items?page=2." }),
		method: opt({ type: "string", ...oneOf(["GET", "HEAD", "POST"]) }),
		headers: opt(map(str({ maxLength: 8_000 }))),
		body: opt(str({ maxLength: MAX_REQUEST_CHARS, description: "Request body of a POST, as text." })),
		saveTo: opt(str({ description: "File to save the whole response body to (relative or absolute), at most 20 MiB." })),
		maxChars: opt(int({ description: `At most ${MAX_FETCH_CHARS.toLocaleString("en-US")}.` })),
		tabId,
	}),
	structuredOutputSchema: Fetched,
	replay: "unsafe",
	prepareArguments: prepared((args) => typeof args.method === "string" ? { ...args, method: args.method.toUpperCase() } : args),
	execute: async (args, api, context) => {
		const call = new BrowserCall(options, api, context);
		const { tab, note } = await call.locate(args.tabId);
		requirePage(tab);
		const request = requestOf(tab.url, args);
		const { method } = request;
		if (method === "POST") call.claim(tab.tabId);
		const unknown = method === "POST" ? ` ${OUTCOME_UNKNOWN}` : "";
		const answer = await call.page({ tabId: tab.tabId, frameId: 0 }, (page) => call.answer(tab.tabId, ANSWER_MS, false, (context) => page.fetch(request, context)))
			.catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)}${unknown}`, { cause: error }); });
		if (!("value" in answer)) throw new Error(`The site did not answer within ${ANSWER_MS / 1000} s.${unknown}`);
		const response = answer.value;
		if ("failed" in response) throw new Error(`${response.failed}${unknown} Look at the tab: the user may have to sign in again, or a file may have to be downloaded with page_click.`);

		const refused = response.status === 401 || response.status === 403 ? "The site refused this request: ask the user to sign in again in the tab and tell you when it is done, or the site expects a header its own page sends." : undefined;
		const hint = [note, refused].filter(Boolean).join("\n") || undefined;
		if (args.saveTo === undefined) return fetched(response, { url: request.url, maxChars: args.maxChars, hint });
		const { path, size } = getOrThrow(await chatFiles(api).save(args.saveTo, response.body, context));
		const { body: _saved, ...head } = response;
		return fetched({ ...head, savedTo: path, bytes: size }, { url: request.url, hint });
	},
}), async (args, { call }) => {
	if (args.method !== "POST") return null;
	const { tab } = await call.locate(args.tabId);
	requirePage(tab);
	const request = requestOf(tab.url, args);
	call.claim(tab.tabId);
	const sends = sentWith(request);
	return {
		capability: "page:fetch-post", target: `POST ${request.url}`, site: request.origin, place: request.origin,
		...(sends === undefined ? {} : { sends }),
	};
});
