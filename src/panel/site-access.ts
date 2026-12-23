import { ext } from "../platform/webext.ts";

const ALL_SITES = { origins: ["<all_urls>"] };

export class SiteAccess {
	#granted = false;

	async watch() {
		const refresh = () => ext.permissions.contains(ALL_SITES).then((granted) => { this.#granted = granted; }).catch(() => {});
		ext.permissions.onAdded.addListener(refresh);
		ext.permissions.onRemoved.addListener(refresh);
		await refresh();
	}

	/** The browser only shows its prompt when this runs directly inside a user gesture. */
	request() {
		if (this.#granted) return;
		void ext.permissions.request(ALL_SITES).then((granted) => { this.#granted = granted; }).catch(() => {});
	}
}
