import type { ChatStatus, ChatSummary } from "../contracts/chat.ts";

export const ATTENTION = ["approval", "failed", "retrying", "running", "waiting"] as const;

export const updatedAt = (chat: ChatSummary) => Math.max(...chat.versions.map((version) => version.updatedAt));

const statusOf = (chat: ChatSummary): ChatStatus =>
	ATTENTION.find((status) => chat.versions.some((version) => version.status === status)) ?? "idle";

/** The next version after the open one that waits for an approval. */
export function approvalVersion({ versions }: ChatSummary, open: number | undefined): number | undefined {
	const start = versions.findIndex((version) => version.id === open) + 1;
	return [...versions.slice(start), ...versions.slice(0, start)].find((version) => version.status === "approval" && version.id !== open)?.id;
}

type ChatGroupKey = "approval" | "today" | "yesterday" | "week" | "earlier";
type ChatItem = { chat: ChatSummary; status: ChatStatus };
type ChatGroup = { key: ChatGroupKey; items: ChatItem[] };
type ChatSearch = { query: string; untitled: string };

export function groupChats(chats: readonly ChatSummary[], now: number, search: ChatSearch = { query: "", untitled: "" }): ChatGroup[] {
	const startOfDay = (daysAgo: number) => {
		const date = new Date(now);
		date.setHours(0, 0, 0, 0);
		date.setDate(date.getDate() - daysAgo);
		return date.getTime();
	};
	const bounds: [ChatGroupKey, number][] = [["today", startOfDay(0)], ["yesterday", startOfDay(1)], ["week", startOfDay(7)]];
	const needle = search.query.trim().toLowerCase();
	const listed = chats.filter((chat) => !needle || (chat.title || search.untitled).toLowerCase().includes(needle))
		.map((chat) => ({ chat, status: statusOf(chat), updatedAt: updatedAt(chat) }))
		.sort((a, b) => Number(b.status === "approval") - Number(a.status === "approval") || b.updatedAt - a.updatedAt);
	const groups = new Map<ChatGroupKey, ChatItem[]>();
	for (const { chat, status, updatedAt } of listed) {
		const key = status === "approval" ? "approval" : bounds.find(([, start]) => updatedAt >= start)?.[0] ?? "earlier";
		groups.set(key, [...groups.get(key) ?? [], { chat, status }]);
	}
	return [...groups].map(([key, items]) => ({ key, items }));
}
