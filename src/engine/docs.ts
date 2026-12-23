import { defineDoc } from "@earendil-works/pi-durable";
import type { ChatFork } from "../contracts/chat.ts";
import type { ModelRef, ProviderProfile, ThinkingLevel } from "../contracts/providers.ts";
import { type BusyMode, DEFAULT_BUSY_MODE, PREFERENCE_DEFAULTS, type Preferences } from "../contracts/settings.ts";

/** `id` is the version's Durable conversation. */
export type VersionRecord = {
	id: number;
	createdAt: number;
	updatedAt: number;
	fork: (ChatFork & { requestId: string }) | null;
};

/** `name` hides `firstInput`; a blank one keeps showing it but still counts as the user's decision. */
export type ChatRecord = {
	id: number;
	firstInput: string | null;
	name: { by: "user" | "model"; text: string } | null;
	current: number;
	versions: VersionRecord[];
};

export type ChatsState = { chats: ChatRecord[] };

export const ChatsDoc = defineDoc<ChatsState>({
	kind: "oshawott.chats",
	version: 1,
	scope: "session",
	initial: () => ({ chats: [] }),
	checkpointWhen: () => true,
});

export type SettingsState = {
	defaultModel: ModelRef | null;
	defaultThinkingLevel: ThinkingLevel;
	busyMode: BusyMode;
	preferences: Preferences;
	/** Null means the built-in instructions. */
	instructions: string | null;
};

export const SettingsDoc = defineDoc<SettingsState>({
	kind: "oshawott.settings",
	version: 2,
	scope: "session",
	initial: () => ({
		defaultModel: null, defaultThinkingLevel: "off", busyMode: DEFAULT_BUSY_MODE, preferences: { ...PREFERENCE_DEFAULTS }, instructions: null,
	}),
	migrate: (value) => {
		const v1 = value as unknown as SettingsState;
		return { ...v1, preferences: { ...PREFERENCE_DEFAULTS, ...v1.preferences } };
	},
	checkpointWhen: () => true,
});

export const ProvidersDoc = defineDoc<{ custom: ProviderProfile[] }>({
	kind: "oshawott.providers",
	version: 1,
	scope: "session",
	initial: () => ({ custom: [] }),
	checkpointWhen: () => true,
});

/** `conversation` is a chat version's id, which also names its files. */
export type FileDelete =
	| { kind: "conversation"; id: string; conversation: number }
	| { kind: "attachments"; id: string; conversation: number; paths: string[] };

export const FileDeletesDoc = defineDoc<{ pending: FileDelete[] }>({
	kind: "oshawott.file-deletes",
	version: 1,
	scope: "session",
	initial: () => ({ pending: [] }),
	checkpointWhen: () => true,
});

export type TargetState = {
	tabId: number | null;
	origin?: string;
	opened: { tabId: number; session: string }[];
	groupId?: number;
};

export const TargetDoc = defineDoc<TargetState>({
	kind: "oshawott.target",
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ tabId: null, opened: [] }),
	migrate: (value) => {
		const v1 = value as unknown as Omit<TargetState, "opened"> & Partial<Pick<TargetState, "opened">>;
		return { ...v1, opened: v1.opened ?? [] };
	},
	checkpointWhen: () => true,
});
