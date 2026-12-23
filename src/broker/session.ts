import { ext } from "../platform/webext.ts";

const KEY = "oshawott-session";

export function browserSession(): () => Promise<string> {
	const fresh = crypto.randomUUID();
	return async () => {
		const stored = (await ext.storage.session.get(KEY))[KEY];
		if (typeof stored === "string") return stored;
		await ext.storage.session.set({ [KEY]: fresh });
		return fresh;
	};
}
