import type { ConversationId } from "@earendil-works/pi-durable";

/** Keeps chats that run at the same time from acting on one tab: the first to act on it has it until its run ends. */
export class TabLeases {
	readonly #holders = new Map<number, ConversationId>();
	readonly #running: (conversation: ConversationId) => boolean;

	constructor(running: (conversation: ConversationId) => boolean) {
		this.#running = running;
	}

	heldByAnother(tabId: number, conversation: ConversationId): boolean {
		const holder = this.#holders.get(tabId);
		return holder !== undefined && holder !== conversation && this.#running(holder);
	}

	claim(tabId: number, conversation: ConversationId): void {
		if (this.heldByAnother(tabId, conversation)) {
			throw new Error(`Another chat that is still running works in tab ${tabId}, so nothing was done. Open a tab of your own with tab_open, or tell the user that tab is taken.`);
		}
		this.#holders.set(tabId, conversation);
	}
}
