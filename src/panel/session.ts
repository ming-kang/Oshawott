import type { ConversationView } from "@earendil-works/pi-durable";
import { shallowRef } from "vue";
import { type ApprovalView, Chat, type Chats } from "../contracts/chat.ts";
import type { ChatConfiguration, Providers } from "../contracts/providers.ts";
import type { Settings } from "../contracts/settings.ts";
import type { Workspace } from "../contracts/workspace.ts";
import { BACKGROUND_CONTEXT, type Reference } from "../lib/chord.ts";
import type { PanelHost } from "./connection.ts";
import { toastError } from "./ui.ts";
import { watchMember } from "./watch-member.ts";

export type EngineRefs = {
	chats: Reference<typeof Chats>; settings: Reference<typeof Settings>; providers: Reference<typeof Providers>; workspace: Reference<typeof Workspace>;
};
export type ChatRef = Reference<typeof Chat>;

type ChatSessionStatus = "new" | "loading" | "open";

export class ChatSession {
	readonly #host: PanelHost;
	readonly #viewChanged: () => void;
	readonly #engine = shallowRef<EngineRefs>();
	readonly #chat = shallowRef<ChatRef>();
	readonly #id = shallowRef<number>();
	readonly #loaded = shallowRef(false);
	readonly approvals = shallowRef<readonly ApprovalView[]>([]);
	readonly target = shallowRef<number | null>(null);
	#generation = 0;
	readonly #task = shallowRef<Promise<void>>();

	constructor(host: PanelHost, viewChanged: () => void) {
		this.#host = host;
		this.#viewChanged = viewChanged;
	}

	get engine() {
		return this.#engine.value;
	}

	get chat() {
		return this.#chat.value;
	}

	get id() {
		return this.#id.value;
	}

	get loaded() {
		return this.#loaded.value;
	}

	get status(): ChatSessionStatus {
		return this.id === undefined ? "new" : this.chat ? "open" : "loading";
	}

	attach(engine: EngineRefs) {
		this.#engine.value = engine;
	}

	markLoaded() {
		this.#loaded.value = true;
	}

	async open(id: number | undefined, prepare: (commit: () => void) => Promise<void>) {
		const generation = ++this.#generation;
		await prepare(() => {
			this.chat?.release();
			this.#chat.value = undefined;
			this.#id.value = id;
			this.approvals.value = [];
			this.target.value = null;
		});
		if (id === undefined) return;
		const next = await this.#host.get(Chat, { id }, BACKGROUND_CONTEXT);
		if (generation !== this.#generation || this.id !== id) {
			next.release();
			return;
		}
		let watches;
		try {
			watches = await Promise.all([
				next.view.watch(BACKGROUND_CONTEXT), next.approvals.watch(BACKGROUND_CONTEXT), next.target.watch(BACKGROUND_CONTEXT),
			]);
		} catch (error) {
			next.release();
			throw error;
		}
		if (generation !== this.#generation || this.id !== id) {
			next.release();
			return;
		}
		this.#chat.value = next;
		const [view, approvals, target] = watches;
		watchMember(view, () => {
			if (this.chat === next) this.#viewChanged();
		});
		watchMember(approvals, (value) => {
			if (this.chat === next) this.approvals.value = value;
		});
		watchMember(target, (value) => {
			if (this.chat === next) this.target.value = value;
		});
	}

	get opened(): ChatRef {
		if (!this.chat) throw new Error("The chat is not open.");
		return this.chat;
	}

	get view(): ConversationView | null {
		return this.loaded && this.id !== undefined ? this.chat?.view.value ?? null : null;
	}

	get configuring() {
		return this.#task.value;
	}

	async with<T>(id: number, use: (target: ChatRef) => Promise<T>): Promise<T> {
		if (this.id === id && this.chat) return use(this.chat);
		const held = await this.#host.get(Chat, { id }, BACKGROUND_CONTEXT);
		try {
			return await use(held);
		} finally {
			held.release();
		}
	}

	configure(configuration: ChatConfiguration): Promise<void> {
		if (this.configuring) return this.configuring;
		const { engine } = this;
		const id = this.id;
		const task = (async () => {
			try {
				if (id !== undefined) await this.with(id, (target) => target.configure(configuration, BACKGROUND_CONTEXT));
				else await engine?.settings.setDefaultConfiguration(configuration, BACKGROUND_CONTEXT);
			} catch (error) {
				toastError(error);
			}
		})();
		this.#task.value = task;
		return task.finally(() => {
			if (this.#task.value === task) this.#task.value = undefined;
		});
	}
}
