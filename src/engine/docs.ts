import { defineDoc } from "@earendil-works/pi-durable";
import {
	type ChatFork, DEFAULT_BUSY_MODE, type BusyMode, type ModelRef, PREFERENCE_DEFAULTS, type Preferences, type ProviderProfile, type ThinkingLevel,
} from "../contracts/chat.ts";

/** `fallback` follows the first message; `manual` and `auto` are never replaced by a generated title. */
type TitleSource = "fallback" | "manual" | "auto";
/** Internal list metadata; runtime status is derived from Durable rather than stored here. */
export type WorkspaceChat = {
	id: number;
	title: string;
	createdAt: number;
	/** Last user-visible activity: a send, a reset, or a finished run. */
	updatedAt: number;
	fallbackTitle?: string;
	titleSource: TitleSource;
	/** Set by the first admitted input, the single opportunity for an automatic title. */
	titleInitialized?: boolean;
	/** Idempotence key of the forkChat call that created this chat; a retried call returns this chat instead of forking again. */
	forkRequestId?: string;
	/** A version's group: the first chat's id. Absent on that first chat and on chats forked before versions existed. */
	group?: number;
	fork?: ChatFork;
	/** On a group's first chat: the version the list shows; absent shows the most recently active one. */
	shown?: number;
};

export type WorkspaceState = {
	chats: WorkspaceChat[];
	defaultModel: ModelRef | null;
	defaultThinkingLevel: ThinkingLevel;
	busyMode: BusyMode;
	preferences: Preferences;
	/** Global native Durable instructions, shared by every chat; absent means the built-in text. */
	instructions?: string;
	/** Legacy chat deletion intents, migrated to FileDeletesDoc on startup. */
	pendingFileDeletes?: number[];
};

type WorkspaceV1 = Omit<WorkspaceState, "chats" | "defaultThinkingLevel" | "busyMode" | "preferences"> & Partial<Preferences> & {
	chats: (Omit<WorkspaceChat, "updatedAt" | "titleSource"> & { updatedAt?: number; titleSource?: TitleSource })[];
	defaultThinkingLevel?: ThinkingLevel;
	busyMode?: BusyMode;
};

export const WorkspaceDoc = defineDoc<WorkspaceState>({
	kind: "oshawott.workspace",
	version: 3,
	scope: "session",
	initial: () => ({
		chats: [], defaultModel: null, defaultThinkingLevel: "off", busyMode: DEFAULT_BUSY_MODE, preferences: { ...PREFERENCE_DEFAULTS },
	}),
	// A v1 document lacks what later releases added; an empty title without a source still follows the first message.
	// A v2 document has its switches, but not the ones added since.
	migrate: (value, fromVersion) => {
		if (fromVersion >= 2) {
			const current = value as unknown as WorkspaceState;
			return { ...current, preferences: { ...PREFERENCE_DEFAULTS, ...current.preferences } };
		}
		const { autoTitle, autoCompaction, autoRetry, confirmActions, chats, defaultThinkingLevel, busyMode, ...rest } = value as unknown as WorkspaceV1;
		return {
			...rest,
			chats: chats.map((chat) => ({
				...chat, updatedAt: chat.updatedAt ?? chat.createdAt, titleSource: chat.titleSource ?? (chat.title ? "manual" : "fallback"),
			})),
			defaultThinkingLevel: defaultThinkingLevel ?? "off",
			busyMode: busyMode ?? DEFAULT_BUSY_MODE,
			preferences: {
				...PREFERENCE_DEFAULTS,
				autoTitle: autoTitle ?? PREFERENCE_DEFAULTS.autoTitle,
				autoCompaction: autoCompaction ?? PREFERENCE_DEFAULTS.autoCompaction,
				autoRetry: autoRetry ?? PREFERENCE_DEFAULTS.autoRetry,
				confirmActions: confirmActions ?? PREFERENCE_DEFAULTS.confirmActions,
			},
		};
	},
	checkpointWhen: () => true,
});

/** Custom provider profiles contain no credentials and are restored before Durable resumes model work. */
export const ProvidersDoc = defineDoc<{ custom: ProviderProfile[] }>({
	kind: "oshawott.providers",
	version: 1,
	scope: "session",
	initial: () => ({ custom: [] }),
	checkpointWhen: () => true,
});

export type FileDelete = { id: string; chat: number; paths?: string[] };

/**
 * Deletions are recorded in the same commit that removes a chat or the last reference to its files.
 * No paths means clear the whole chat. Keep the original document kind so outstanding attachment intents survive upgrades.
 */
export const FileDeletesDoc = defineDoc<{ pending: FileDelete[] }>({
	kind: "oshawott.attachment-deletes",
	version: 1,
	scope: "session",
	initial: () => ({ pending: [] }),
	checkpointWhen: () => true,
});

export type TargetState = {
	tabId: number | null;
	/** The HTTP origin or local document URL the target was bound to; a change re-binds and is noted once. */
	origin?: string;
	/** Tabs this chat opened, each with the broker session it was opened under. */
	opened: { tabId: number; session: string }[];
	/** The tab group this chat's opened tabs join; absent where grouping is unavailable. */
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
