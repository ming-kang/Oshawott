import type { ChatSummary } from "../contracts/chat.ts";

type Slot = { chat: number; entry: number };
/** A user message's versions, oldest first: the chat to open for each, and the one showing. */
export type VersionSwitch = { slot: Slot; index: number; chats: readonly number[] };

const sameSlot = (a: Slot, b: Slot) => a.chat === b.chat && a.entry === b.entry;

/**
 * The versions of each user message chat `current` shows, keyed by its entry id. `users` are its loaded user entries
 * in order; `from` is the earliest loaded entry while older history is not loaded. A version's resent input is the first
 * user entry after its fork point, which only a loaded fork point can tell.
 */
export function versionSwitches(chats: readonly ChatSummary[], current: number | undefined, users: readonly number[], from?: number): Map<number, VersionSwitch> {
	const switches = new Map<number, VersionSwitch>();
	const byId = new Map(chats.map((chat) => [chat.id, chat]));
	const self = current === undefined ? undefined : byId.get(current);
	if (!self) return switches;
	const members = chats.filter((chat) => chat.group === self.group);
	if (members.length < 2) return switches;
	const resent = (at: number | null) => {
		if (from !== undefined && (at === null || from > at)) return undefined;
		return users.find((id) => at === null || id > at);
	};
	// Every ancestor's entries up to a fork point are in this chat's own history, under the same ids.
	const slotOf = (entry: number): Slot => {
		let chat = self;
		while (chat.fork) {
			const { at, parent, slot } = chat.fork;
			if (at !== null && entry <= at) {
				const up = byId.get(parent);
				if (!up) break;
				chat = up;
				continue;
			}
			if (resent(at) === entry) return slot;
			break;
		}
		return { chat: chat.id, entry };
	};
	for (const entry of users) {
		const slot = slotOf(entry);
		const original = byId.get(slot.chat);
		const forks = members.filter((chat) => chat.fork && sameSlot(chat.fork.slot, slot))
			.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
		if (!original || !forks.length) continue;
		const versions = [original, ...forks];
		// Which version a chat continues at this message: its own, or its parent's when it branched after that one's input.
		const known = new Map<number, ChatSummary | undefined>();
		const versionOf = (chat: ChatSummary): ChatSummary | undefined => {
			if (known.has(chat.id)) return known.get(chat.id);
			known.set(chat.id, undefined);
			let found: ChatSummary | undefined;
			if (chat.id === slot.chat || (chat.fork && sameSlot(chat.fork.slot, slot))) found = chat;
			else if (chat.fork && chat.fork.at !== null) {
				const parent = byId.get(chat.fork.parent);
				const version = parent && versionOf(parent);
				const before = version?.fork?.at ?? null;
				if (version && (version.id === slot.chat ? chat.fork.at >= slot.entry : before === null || chat.fork.at > before)) found = version;
			}
			known.set(chat.id, found);
			return found;
		};
		const index = versions.indexOf(versionOf(self)!);
		if (index < 0) continue;
		// A version opens as the most recently active chat that continues it.
		const targets = versions.map((version, at) => {
			if (at === index) return self.id;
			let best = version;
			for (const member of members) if (versionOf(member) === version && member.updatedAt > best.updatedAt) best = member;
			return best.id;
		});
		switches.set(entry, { slot, index, chats: targets });
	}
	return switches;
}
