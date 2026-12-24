import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { EntryId, EntryRecord, LiveState, TaskId, TranscriptItem as DurableItem, TranscriptView } from "@earendil-works/pi-durable";
import type { ChatVersion } from "../contracts/chat.ts";
import { USER_ENTRY } from "../lib/user-message.ts";
import { versionSwitches, type VersionSwitch } from "./versions.ts";

export type TranscriptItem =
	| { key: string; kind: "entry"; entry: EntryRecord }
	| { key: string; kind: "live"; message: AssistantMessage; taskId: TaskId; attempt: number }
	| { key: string; kind: "earlier" }
	| { key: string; kind: "gap"; gap: Extract<DurableItem, { kind: "gap" }> };

const isUser = (entry: EntryRecord) => entry.kind === "pi.user" || entry.kind === USER_ENTRY;

export function transcriptVersions(items: readonly DurableItem[], versions: readonly ChatVersion[], current: number | undefined) {
	const result = new Map<number, VersionSwitch>();
	let users: number[] = [];
	let partial = false;
	let from: number | undefined;
	const flush = () => {
		if (users.length) {
			for (const [entry, choice] of versionSwitches(versions, current, users, from)) result.set(entry, choice);
		}
		users = [];
		from = undefined;
	};
	for (const item of items) {
		if (item.kind === "earlier" || item.kind === "gap") {
			flush();
			partial = true;
		} else {
			if (partial) from ??= item.entry.id;
			if (isUser(item.entry)) users.push(item.entry.id);
		}
	}
	flush();
	return result;
}

/** Scheduler-salvaged partial entries can lack byTaskId. */
function continuesResponse(before: AssistantMessage, after: AssistantMessage): boolean {
	if (before.timestamp !== after.timestamp || before.provider !== after.provider || before.model !== after.model || before.content.length > after.content.length) return false;
	return before.content.every((block, index) => {
		const next = after.content[index];
		if (block.type === "text") return next?.type === "text" && next.text.startsWith(block.text);
		if (block.type === "thinking") return next?.type === "thinking" && next.thinking.startsWith(block.thinking);
		return next?.type === "toolCall" && next.id === block.id && next.name === block.name;
	});
}

function hasContent(message: AssistantMessage | undefined) {
	return message?.content.some((block) => (block.type === "text" && block.text) || (block.type === "thinking" && block.thinking) || block.type === "toolCall");
}

export function transcriptItems(view: TranscriptView, previous: readonly TranscriptItem[] = []): TranscriptItem[] {
	const previousLive = previous.find((item): item is Extract<TranscriptItem, { kind: "live" }> => item.kind === "live");
	const previousEntries = new Map(previous.flatMap((item) => item.kind === "entry" ? [[item.entry.id, item.key] as const] : []));
	const items: TranscriptItem[] = [];
	for (const item of view.items) {
		if (item.kind === "earlier") items.push({ key: "earlier", kind: "earlier" });
		else if (item.kind === "gap") items.push({ key: `gap:${item.after}:${item.upTo}`, kind: "gap", gap: item });
		else {
			const entry = item.entry;
			let key = previousEntries.get(entry.id) ?? `entry:${entry.id}`;
			// Durable reuses one task ID across a run's generations.
			if (!previousEntries.has(entry.id) && entry.kind === "pi.assistant" && previousLive) {
				const message = entry.model?.[0];
				if (message?.role === "assistant" && (entry.byTaskId === undefined || entry.byTaskId === previousLive.taskId)
					&& continuesResponse(previousLive.message, message)) key = previousLive.key;
			}
			items.push({ key, kind: "entry", entry });
		}
	}
	const live = view.docs["pi.live"] as LiveState | undefined;
	const message = live?.generation?.message;
	if (live?.run && message && hasContent(message)) {
		const occupied = new Set(items.map((item) => item.key));
		const base = `live:${live.run.taskId}:${live.generation!.attempt}`;
		let key = base;
		for (let suffix = 1; occupied.has(key); suffix++) key = `${base}:active:${suffix}`;
		items.push({ key, kind: "live", message, taskId: live.run.taskId, attempt: live.generation!.attempt });
	}
	return items;
}

/** A run's steps follow its header as rows of their own, so a card keeps its element when its run starts to fold. */
type TranscriptRow =
	| { key: string; kind: "item"; item: TranscriptItem; step?: { run: string; recent: boolean } }
	| { key: string; kind: "run"; steps: number; failures: number };

const RUN_FOLD_THRESHOLD = 3;
const RECENT_CALLS = 2;

const assistantMessage = (item: TranscriptItem) => {
	const message = item.kind === "live" ? item.message : item.kind === "entry" && item.entry.kind === "pi.assistant" ? item.entry.model?.[0] : undefined;
	return message?.role === "assistant" ? message : undefined;
};

const hasText = (message: AssistantMessage) => message.content.some((block) => block.type === "text" && block.text.trim());

const toolCalls = (item: TranscriptItem): number => {
	const message = assistantMessage(item);
	if (!message || message.stopReason === "error" || hasText(message)) return 0;
	return message.content.filter((block) => block.type === "toolCall").length;
};

const isToolResult = (item: TranscriptItem): boolean =>
	item.kind === "entry" && item.entry.kind === "pi.tool-result" && item.entry.model?.[0]?.role === "toolResult";

export function groupToolRuns(items: readonly TranscriptItem[], busy: boolean): TranscriptRow[] {
	const rows: TranscriptRow[] = [];
	let run: TranscriptItem[] = [];
	let steps = 0;
	let failures = 0;
	const flush = (working = false) => {
		if (!run.length) return;
		const key = steps > RUN_FOLD_THRESHOLD ? `run:${run[0]!.key}` : undefined;
		if (key) rows.push({ key, kind: "run", steps, failures });
		let recentFrom = run.length;
		if (working) for (let shown = 0; shown < RECENT_CALLS && recentFrom > 0;) shown += toolCalls(run[--recentFrom]!);
		for (const [index, item] of run.entries()) {
			rows.push({ key: item.key, kind: "item", item, ...(key ? { step: { run: key, recent: index >= recentFrom } } : {}) });
		}
		run = [];
		steps = 0;
		failures = 0;
	};
	for (const item of items) {
		const calls = toolCalls(item);
		if (calls) {
			run.push(item);
			steps += calls;
		} else if (run.length && isToolResult(item)) {
			run.push(item);
			const message = item.kind === "entry" ? item.entry.model?.[0] : undefined;
			if (message?.role === "toolResult" && message.isError) failures++;
		} else {
			flush(item.kind === "live" && !hasText(item.message));
			rows.push({ key: item.key, kind: "item", item });
		}
	}
	flush(busy);
	return rows;
}

export function hasVisibleAnswer(items: readonly TranscriptItem[]) {
	return items.some((item) => {
		if (item.kind === "live") return true;
		if (item.kind !== "entry") return false;
		return item.entry.kind === "pi.user" || item.entry.kind === USER_ENTRY || item.entry.kind === "pi.assistant";
	});
}

export type ErrorNoticeSpec =
	| { mode: "normal" | "suppressed"; raw: string }
	| { mode: "recovered"; raw: string; raws: readonly string[] }
	| { mode: "retrying"; raw: string; at: number };

function errorRaw(item: TranscriptItem | undefined): string | undefined {
	if (item?.kind !== "entry" || item.entry.kind !== "pi.assistant") return undefined;
	const message = item.entry.model?.[0];
	return message?.role === "assistant" && message.stopReason === "error" ? message.errorMessage : undefined;
}

type PresentedItem = { item: TranscriptItem; notice?: ErrorNoticeSpec; forkFrom?: EntryId };

export function transcriptRows(items: readonly TranscriptItem[], live: LiveState | undefined) {
	const busy = Boolean(live?.run);
	const retry = live?.generation?.retry;
	const failure = busy ? undefined : live?.runFailure;
	const lastEntry = items.findLast((item) => item.kind === "entry");
	const lastAssistant = items.findLastIndex((item) => item.kind === "entry" && item.entry.kind === "pi.assistant");
	const presentation = new Map<TranscriptItem, PresentedItem>();
	let lastUser: EntryId | undefined;
	let recovered: { row: PresentedItem; raw: string }[] = [];
	const flush = () => {
		const last = recovered.at(-1);
		if (!last) return;
		last.row.notice = { mode: "recovered", raw: last.raw, raws: recovered.map(({ raw }) => raw) };
		recovered = [];
	};
	for (const [index, item] of items.entries()) {
		const row: PresentedItem = { item };
		presentation.set(item, row);
		if (item.kind === "gap") lastUser = undefined;
		if (item.kind === "entry") {
			if (isUser(item.entry)) lastUser = item.entry.id;
			else if (item.entry.kind === "pi.assistant") row.forkFrom = lastUser;
		}
		const raw = errorRaw(item);
		if (raw === undefined) { flush(); continue; }
		if (item === lastEntry && retry) {
			flush();
			row.notice = { mode: "retrying", raw, at: retry.at };
		} else if (item === lastEntry && failure?.reason === "model_error") {
			flush();
			row.notice = { mode: "suppressed", raw };
		} else if (index < lastAssistant) {
			row.notice = { mode: "suppressed", raw };
			recovered.push({ row, raw });
		} else {
			flush();
			row.notice = { mode: "normal", raw };
		}
	}
	flush();
	return {
		lastError: errorRaw(lastEntry),
		rows: groupToolRuns(items, busy).map((row) => row.kind === "run" ? row : { ...row, row: presentation.get(row.item)! }),
	};
}
