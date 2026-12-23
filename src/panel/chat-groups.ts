import type { ChatSummary } from "../contracts/chat.ts";

export const ATTENTION = ["approval", "failed", "retrying", "running", "waiting"] as const;

export function listedChats(chats: readonly ChatSummary[]): ChatSummary[] {
	const groups = new Map<number, ChatSummary[]>();
	for (const chat of chats) {
		const members = groups.get(chat.group);
		if (members) members.push(chat);
		else groups.set(chat.group, [chat]);
	}
	return [...groups.values()].map((members) => {
		const shown = members.find((chat) => chat.shown) ?? members[0]!;
		if (members.length === 1) return shown;
		const status = ATTENTION.find((status) => members.some((chat) => chat.status === status)) ?? shown.status;
		return { ...shown, status, updatedAt: Math.max(...members.map((chat) => chat.updatedAt)) };
	});
}

type ChatGroupKey = "approval" | "today" | "yesterday" | "week" | "earlier";
type ChatGroup = { key: ChatGroupKey; chats: ChatSummary[] };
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
	const groups = new Map<ChatGroupKey, ChatSummary[]>();
	for (const chat of [...chats].sort((a, b) => Number(b.status === "approval") - Number(a.status === "approval") || b.updatedAt - a.updatedAt)) {
		if (needle && !(chat.title || search.untitled).toLowerCase().includes(needle)) continue;
		const key = chat.status === "approval" ? "approval" : bounds.find(([, start]) => chat.updatedAt >= start)?.[0] ?? "earlier";
		const group = groups.get(key);
		if (group) group.push(chat);
		else groups.set(key, [chat]);
	}
	return [...groups].map(([key, items]) => ({ key, chats: items }));
}
