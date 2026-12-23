import { ext } from "../platform/webext.ts";

const KEY = "oshawott-session";

/** One id per browser session; without `storage.session`, one per background page. */
export function browserSession(): () => Promise<string> {
	const fresh = crypto.randomUUID();
	return async () => {
		const store = ext.storage?.session;
		if (!store) return fresh;
		const stored = (await store.get(KEY))[KEY];
		if (typeof stored === "string") return stored;
		await store.set({ [KEY]: fresh });
		return fresh;
	};
}
