import { defineDoc } from "@earendil-works/pi-durable";
import {
	type ChatFork, DEFAULT_BUSY_MODE, type BusyMode, type ModelRef, PREFERENCE_DEFAULTS, type Preferences, type ProviderProfile, type ThinkingLevel,
} from "../contracts/chat.ts";

type TitleSource = "fallback" | "manual" | "auto";
export type WorkspaceChat = {
	id: number;
	title: string;
	createdAt: number;
	updatedAt: number;
	fallbackTitle?: string;
	titleSource: TitleSource;
	titleInitialized?: boolean;
	forkRequestId?: string;
	group?: number;
	fork?: ChatFork;
	shown?: number;
};

export const groupOf = (chat: WorkspaceChat) => chat.group ?? chat.id;

export type WorkspaceState = {
	chats: WorkspaceChat[];
	defaultModel: ModelRef | null;
	defaultThinkingLevel: ThinkingLevel;
	busyMode: BusyMode;
	preferences: Preferences;
	instructions?: string;
};

export type LegacyWorkspaceState = WorkspaceState & { pendingFileDeletes?: number[] };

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

export const ProvidersDoc = defineDoc<{ custom: ProviderProfile[] }>({
	kind: "oshawott.providers",
	version: 1,
	scope: "session",
	initial: () => ({ custom: [] }),
	checkpointWhen: () => true,
});

export type FileDelete = { id: string; chat: number; paths?: string[] };

const LEGACY_FILE_DELETES_KIND = "oshawott.attachment-deletes";

export const FileDeletesDoc = defineDoc<{ pending: FileDelete[] }>({
	kind: LEGACY_FILE_DELETES_KIND,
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
