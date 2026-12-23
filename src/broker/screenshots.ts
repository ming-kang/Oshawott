import { Serial } from "../lib/serial.ts";
import { sleep } from "../lib/time.ts";
import { ext } from "../platform/webext.ts";
import type { Debuggers } from "./cdp.ts";

/** Chromium allows two captureVisibleTab calls a second. */
const SPACING_MS = 550;
const QUOTA = /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/;
const QUOTA_RETRY_MS = 1_000;
const JPEG = { format: "jpeg", quality: 85 };

export class Screenshots {
	readonly #debuggers: Debuggers;
	readonly #line = new Serial();
	#last = 0;

	constructor(debuggers: Debuggers) {
		this.#debuggers = debuggers;
	}

	async capture(tabId: number, native: boolean): Promise<string> {
		if (ext.tabs.captureTab) return ext.tabs.captureTab(tabId, JPEG);
		if (native && this.#debuggers.supported) {
			const { active } = await ext.tabs.get(tabId);
			if (this.#debuggers.attached(tabId) || (!active && (await this.#debuggers.native(tabId)).reason === undefined)) {
				try {
					return await this.#debuggers.capture(tabId);
				} catch (error) {
					if (!active) throw new Error(`Tab ${tabId} is in the background and gave no picture: bring it to the front with tab_activate first.`, { cause: error });
				}
			}
		}
		return this.#line.run(() => this.#captureVisible(tabId));
	}

	/** captureVisibleTab takes a window, not a tab, so a switch during the capture would hand over whatever the user turned to. */
	async #captureVisible(tabId: number): Promise<string> {
		await sleep(Math.max(0, this.#last + SPACING_MS - Date.now()));
		let moved = false;
		let windowId: number | undefined;
		const activated = (info: { tabId: number; windowId: number }) => {
			if (info.windowId === windowId && info.tabId !== tabId) moved = true;
		};
		const updated = (id: number, change: { status?: string; url?: string }) => {
			if (id === tabId && (change.url !== undefined || change.status === "loading")) moved = true;
		};
		ext.tabs.onActivated.addListener(activated);
		ext.tabs.onUpdated.addListener(updated);
		try {
			const tab = await ext.tabs.get(tabId);
			windowId = tab.windowId;
			if (!tab.active || windowId === undefined) throw new Error(`Tab ${tabId} is not visible: bring it to the front with tab_activate first.`);
			const dataUrl = await this.#shoot(windowId);
			const after = await ext.tabs.get(tabId);
			if (moved || !after.active || after.windowId !== windowId || after.url !== tab.url) {
				throw new Error(`Tab ${tabId} changed while it was being captured, so the picture was discarded: try again.`);
			}
			return dataUrl;
		} finally {
			ext.tabs.onActivated.removeListener(activated);
			ext.tabs.onUpdated.removeListener(updated);
		}
	}

	async #shoot(windowId: number): Promise<string> {
		const capture = ext.tabs.captureVisibleTab;
		if (!capture) throw new Error("This browser cannot capture screenshots.");
		const shoot = () => capture.call(ext.tabs, windowId, JPEG);
		try {
			return await shoot().catch(async (error: unknown) => {
				if (!QUOTA.test(String(error))) throw error;
				await sleep(QUOTA_RETRY_MS);
				return shoot();
			});
		} finally {
			this.#last = Date.now();
		}
	}
}
