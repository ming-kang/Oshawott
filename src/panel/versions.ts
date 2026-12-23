import type { ChatFork, ChatVersion } from "../contracts/chat.ts";
import { entryOrigin } from "../lib/chat-versions.ts";

type Slot = ChatFork["slot"];
export type VersionSwitch = { slot: Slot; index: number; targets: readonly number[] };

const sameSlot = (a: Slot, b: Slot) => a.version === b.version && a.entry === b.entry;

/** Which versions each user entry of `current` can switch to; `from` is the first loaded entry when earlier ones are missing. */
export function versionSwitches(
	versions: readonly ChatVersion[], current: number | undefined, users: readonly number[], from?: number,
): Map<number, VersionSwitch> {
	const switches = new Map<number, VersionSwitch>();
	const byId = new Map(versions.map((version) => [version.id, version]));
	const self = current === undefined ? undefined : byId.get(current);
	if (!self || versions.length < 2) return switches;
	const resent = (at: number | null) => {
		if (from !== undefined && (at === null || from > at)) return undefined;
		return users.find((id) => at === null || id > at);
	};
	const slotOf = (entry: number): Slot => {
		const { id, fork } = entryOrigin(versions, self, entry);
		return fork && resent(fork.at) === entry ? fork.slot : { version: id, entry };
	};
	for (const entry of users) {
		const slot = slotOf(entry);
		const original = byId.get(slot.version);
		const forks = versions.filter((version) => version.fork && sameSlot(version.fork.slot, slot))
			.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
		if (!original || !forks.length) continue;
		const choices = [original, ...forks];
		const known = new Map<number, ChatVersion | undefined>();
		const choiceOf = (version: ChatVersion): ChatVersion | undefined => {
			if (known.has(version.id)) return known.get(version.id);
			known.set(version.id, undefined);
			let found: ChatVersion | undefined;
			if (choices.includes(version)) found = version;
			else if (version.fork && version.fork.at !== null) {
				const parent = byId.get(version.fork.parent);
				const choice = parent && choiceOf(parent);
				const before = choice?.fork?.at ?? null;
				if (choice && (choice === original ? version.fork.at >= slot.entry : before === null || version.fork.at > before)) found = choice;
			}
			known.set(version.id, found);
			return found;
		};
		const index = choices.indexOf(choiceOf(self)!);
		if (index < 0) continue;
		const targets = choices.map((choice, at) => {
			if (at === index) return self.id;
			let best = choice;
			for (const version of versions) if (choiceOf(version) === choice && version.updatedAt > best.updatedAt) best = version;
			return best.id;
		});
		switches.set(entry, { slot, index, targets });
	}
	return switches;
}
