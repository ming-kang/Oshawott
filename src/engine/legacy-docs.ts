import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import type { ModelRef, ThinkingLevel } from "../contracts/providers.ts";
import { type BusyMode, DEFAULT_BUSY_MODE, PREFERENCE_DEFAULTS, type Preferences } from "../contracts/settings.ts";
import type { Context } from "../lib/chord.ts";
import { type ChatRecord, ChatsDoc, type FileDelete, FileDeletesDoc, SettingsDoc, type SettingsState, type VersionRecord } from "./docs.ts";

type OldChat = {
	id: number;
	title: string;
	createdAt: number;
	updatedAt?: number;
	fallbackTitle?: string;
	titleSource?: "fallback" | "manual" | "auto";
	forkRequestId?: string;
	group?: number;
	fork?: { parent: number; at: number | null; slot: { chat: number; entry: number } };
	shown?: number;
};

type OldWorkspace = Partial<Preferences> & {
	chats: OldChat[];
	defaultModel: ModelRef | null;
	defaultThinkingLevel?: ThinkingLevel;
	busyMode?: BusyMode;
	preferences?: Partial<Preferences>;
	instructions?: string;
	pendingFileDeletes?: number[];
};

/** Releases up to 0.3.1 kept every chat and setting here. */
const OldWorkspaceDoc = defineDoc<OldWorkspace>({
	kind: "oshawott.workspace",
	version: 3,
	scope: "session",
	initial: () => ({ chats: [], defaultModel: null }),
	migrate: (value) => value as unknown as OldWorkspace,
	checkpointWhen: () => true,
});

const OldFileDeletesDoc = defineDoc<{ pending: { id: string; chat: number; paths?: string[] }[] }>({
	kind: "oshawott.attachment-deletes",
	version: 1,
	scope: "session",
	initial: () => ({ pending: [] }),
	checkpointWhen: () => true,
});

function versionOf(chat: OldChat): VersionRecord {
	const { id, createdAt, updatedAt = createdAt, fork, forkRequestId = "" } = chat;
	return {
		id, createdAt, updatedAt,
		fork: fork ? { parent: fork.parent, at: fork.at, slot: { version: fork.slot.chat, entry: fork.slot.entry }, requestId: forkRequestId } : null,
	};
}

function nameOf({ title, titleSource = title ? "manual" : "fallback" }: OldChat): ChatRecord["name"] {
	if (titleSource === "fallback") return null;
	return { by: titleSource === "manual" ? "user" : "model", text: title };
}

function chatsOf(old: readonly OldChat[]): ChatRecord[] {
	const groups = new Map<number, OldChat[]>();
	for (const chat of old) {
		const group = chat.group ?? chat.id;
		groups.set(group, [...groups.get(group) ?? [], chat]);
	}
	return [...groups].map(([group, members]) => {
		const root = members.find((chat) => chat.id === group) ?? members[0]!;
		const versions = members.map(versionOf);
		const latest = versions.reduce((best, version) => version.updatedAt > best.updatedAt ? version : best);
		const name = nameOf(root);
		return {
			id: root.id,
			firstInput: root.fallbackTitle || (name ? null : root.title) || null,
			name,
			current: versions.find((version) => version.id === root.shown)?.id ?? latest.id,
			versions,
		};
	});
}

function settingsOf(old: OldWorkspace): SettingsState {
	const preferences = { ...PREFERENCE_DEFAULTS };
	for (const key of Object.keys(preferences) as (keyof Preferences)[]) preferences[key] = old.preferences?.[key] ?? old[key] ?? preferences[key];
	return {
		defaultModel: old.defaultModel,
		defaultThinkingLevel: old.defaultThinkingLevel ?? "off",
		busyMode: old.busyMode ?? DEFAULT_BUSY_MODE,
		preferences,
		instructions: old.instructions ?? null,
	};
}

export async function adoptLegacyDocs(harness: Harness, context: Context) {
	const [workspace, deletes] = await Promise.all([
		harness.snapshot(OldWorkspaceDoc, context), harness.snapshot(OldFileDeletesDoc, context),
	]);
	if (!workspace && !deletes) return;
	const pending: FileDelete[] = [
		...(workspace?.pendingFileDeletes ?? []).map((conversation) => ({ kind: "conversation" as const, id: crypto.randomUUID(), conversation })),
		...(deletes?.pending ?? []).map(({ id, chat, paths }) => paths
			? { kind: "attachments" as const, id, conversation: chat, paths: [...paths] }
			: { kind: "conversation" as const, id, conversation: chat }),
	];
	await harness.commit(async (tx) => {
		if (workspace) {
			(await tx.doc(ChatsDoc)).chats = chatsOf(workspace.chats);
			Object.assign(await tx.doc(SettingsDoc), settingsOf(workspace));
			await tx.retireDoc(OldWorkspaceDoc);
		}
		if (deletes) await tx.retireDoc(OldFileDeletesDoc);
		if (pending.length) (await tx.doc(FileDeletesDoc)).pending.push(...pending);
	}, context);
}
