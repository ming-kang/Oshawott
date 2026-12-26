import type { ChatNews } from "../contracts/chat.ts";
import { type Language, savedLanguage } from "../lib/language.ts";
import type { ActivitySnapshot } from "./activity.ts";
import { chatTitle, findVersion } from "./chats.ts";
import type { ChatsState } from "./docs.ts";

/** How long a chat's panel has to report the news as seen before it is shown elsewhere. */
const UNSEEN_AFTER_MS = 1_500;

const WORDS: Record<Language, Record<ChatNews, string> & { untitled: string }> = {
	"zh-CN": { approval: "等待你处理", done: "已完成", failed: "运行失败", untitled: "新对话" },
	en: { approval: "Waiting for you", done: "Done", failed: "Failed", untitled: "New chat" },
};

export interface Notice { readonly version: number; readonly title: string; readonly message: string }

interface AttentionOptions {
	readonly badge: (text: string) => void;
	readonly notify: (notice: Notice) => void;
	readonly notifies: () => boolean;
}

/** Tells the user outside the panel which chats wait for them, and which ended without them seeing it. */
export class Attention {
	readonly #options: AttentionOptions;
	#chats: Readonly<ChatsState> = { chats: [] };
	#waiting = 0;
	#shown = "";
	#badgeTimer: ReturnType<typeof setTimeout> | undefined;
	readonly #noticeTimers = new Set<ReturnType<typeof setTimeout>>();

	constructor(options: AttentionOptions) {
		this.#options = options;
	}

	setChats(chats: Readonly<ChatsState>) {
		this.#chats = chats;
		this.#update();
	}

	setActivity({ items }: ActivitySnapshot) {
		this.#waiting = new Set(items.filter((item) => item.status === "approval").map((item) => item.chat)).size;
		this.#update();
	}

	announce(version: number, news: ChatNews) {
		const timer = setTimeout(() => {
			this.#noticeTimers.delete(timer);
			const found = findVersion(this.#chats as ChatsState, version);
			if (found?.version.news !== news || !this.#options.notifies()) return;
			const words = WORDS[savedLanguage()];
			this.#options.notify({ version, title: chatTitle(found.chat) || words.untitled, message: words[news] });
		}, UNSEEN_AFTER_MS);
		this.#noticeTimers.add(timer);
	}

	close() {
		clearTimeout(this.#badgeTimer);
		for (const timer of this.#noticeTimers) clearTimeout(timer);
	}

	#mark(): string {
		if (this.#waiting) return String(Math.min(this.#waiting, 99));
		const news = new Set(this.#chats.chats.flatMap((chat) => chat.versions.map((version) => version.news)));
		return news.has("failed") ? "!" : news.has("done") ? "✓" : "";
	}

	#show(text: string) {
		this.#shown = text;
		this.#options.badge(text);
	}

	#update() {
		clearTimeout(this.#badgeTimer);
		const mark = this.#mark();
		if (mark === this.#shown || mark === "" || this.#waiting) return this.#show(mark);
		if (/^\d/.test(this.#shown)) this.#show("");
		this.#badgeTimer = setTimeout(() => this.#show(this.#mark()), UNSEEN_AFTER_MS);
	}
}
