import type { Conversation, ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import type { ChatNews } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";
import { KeyedSerial } from "../lib/serial.ts";
import { type ChatRecord, ChatsDoc, type ChatsState, type VersionRecord } from "./docs.ts";
import { gone } from "./errors.ts";

export const chatTitle = (chat: Readonly<ChatRecord>) => chat.name?.text || chat.firstInput || "";

export const allVersions = (state: Readonly<ChatsState> | undefined): readonly Readonly<VersionRecord>[] =>
	state?.chats.flatMap((chat) => chat.versions) ?? [];

type Found = { chat: ChatRecord; version: VersionRecord };

export function findVersion(state: ChatsState | undefined, id: number): Found | undefined {
	for (const chat of state?.chats ?? []) {
		const version = chat.versions.find((item) => item.id === id);
		if (version) return { chat, version };
	}
	return undefined;
}

export async function touchVersion(tx: Tx, id: number, at: number, news?: ChatNews) {
	const version = findVersion(await tx.doc(ChatsDoc), id)?.version;
	if (!version) return;
	if (version.updatedAt < at) version.updatedAt = at;
	if (news) version.news = news;
}

export class Chats {
	readonly #harness: Harness;
	readonly #lines = new KeyedSerial<number>();

	constructor(harness: Harness) {
		this.#harness = harness;
	}

	async version(id: number, context: Context): Promise<Readonly<Found>> {
		const found = findVersion(await this.#harness.snapshot(ChatsDoc, context), id);
		if (!found) throw gone(id);
		return found;
	}

	async conversation(id: number, context: Context): Promise<Conversation> {
		await this.version(id, context);
		const conversation = await this.#harness.conversation(id as ConversationId, context);
		if (!conversation) throw gone(id);
		return conversation;
	}

	async exclusive<T>(id: number, context: Context, operation: (found: Readonly<Found>) => Promise<T>): Promise<T> {
		const { chat } = await this.version(id, context);
		return this.#lines.run(chat.id, async () => operation(await this.version(id, context)));
	}
}
