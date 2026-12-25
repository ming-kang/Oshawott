import type { PageRequest, PageResponse } from "../contracts/page.ts";
import { readBody } from "../lib/bytes.ts";
import type { Context } from "../lib/chord.ts";
import { MAX_PAGE_FETCH_BYTES } from "../lib/file-limits.ts";

const UNREACHED = "The request failed, and the browser does not say why. The site may have redirected it to another site (a login that expired, " +
	"a file kept elsewhere), or the page's security policy may forbid requests.";

export async function requestSite({ origin, url, method, headers, body }: PageRequest, context: Context): Promise<PageResponse | { failed: string }> {
	if (location.origin !== origin) throw new Error(`Nothing was requested: the tab has left ${origin}.`);
	try {
		const response = await fetch(url, {
			method,
			...(headers ? { headers } : {}),
			...(body === undefined ? {} : { body }),
			// In "cors" mode another site would receive the request, even where its answer cannot be read.
			mode: "same-origin",
			credentials: "same-origin",
			cache: "no-store",
			signal: context.abortSignal ?? null,
		});
		return {
			status: response.status, statusText: response.statusText, url: response.url,
			contentType: response.headers.get("content-type") ?? "",
			body: await readBody(response, MAX_PAGE_FETCH_BYTES),
		};
	} catch (error) {
		// In Firefox the errors of fetch belong to the page's realm, where `instanceof` fails.
		const { name, message } = error as Error;
		return { failed: name === "TypeError" ? UNREACHED : message };
	}
}
