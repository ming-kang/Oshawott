import {
	AgentDoc, configure, type Conversation, type ConversationId, type ConversationInit, type Cursor, type EntryId, type EntryRecord,
} from "@earendil-works/pi-durable";
import type { ChatFork } from "../contracts/chat.ts";
import { USER_ENTRY } from "../lib/user-message.ts";
import { entryOrigin } from "../lib/chat-versions.ts";
import type { Context } from "../lib/chord.ts";
import { admitInput } from "./admission.ts";
import { inputForUpdate, requireContentVision } from "./attachments.ts";
import { findVersion } from "./chats.ts";
import { ChatsDoc, TargetDoc, type VersionRecord } from "./docs.ts";
import { gone, invalid } from "./errors.ts";
import type { EngineServices } from "./facet-services.ts";
import { copyWorkspace } from "./file-store.ts";
import { syncInstructions } from "./instructions.ts";
import { retarget } from "./target.ts";

const isUserEntry = (entry: EntryRecord) => entry.kind === "pi.user" || entry.kind === USER_ENTRY;

async function firstUserAfter(conversation: Conversation, at: number | null, ctx: Context): Promise<number | undefined> {
	let cursor: Cursor | undefined;
	do {
		const page = await conversation.entries({ ...(at === null ? {} : { minEntryId: (at + 1) as EntryId }), order: "ascending" }, 50, cursor, ctx);
		const found = page.items.find(isUserEntry);
		if (found) return found.id;
		cursor = page.next;
	} while (cursor);
	return undefined;
}

async function forkSlot(
	conversation: Conversation, versions: readonly VersionRecord[], parent: VersionRecord, entry: number, ctx: Context,
): Promise<ChatFork["slot"]> {
	const { id, fork } = entryOrigin(versions, parent, entry);
	return fork && await firstUserAfter(conversation, fork.at, ctx) === entry ? { ...fork.slot } : { version: id, entry };
}

async function inputAt(conversation: Conversation, entry: EntryId, text: string | undefined, ctx: Context) {
	const { items: [record] } = await conversation.entries({ minEntryId: entry, maxEntryId: entry }, 1, undefined, ctx);
	if (!record || !isUserEntry(record)) return invalid("Not a user message.");
	const message = record.model?.find((item) => item.role === "user");
	return inputForUpdate({
		content: message?.role === "user" ? message.content : "",
		...(record.kind === USER_ENTRY ? { entry: { kind: record.kind, data: record.data } } : {}),
	}, text, [], new Set());
}

interface ForkRequest { version: number; entry: EntryId; text?: string; requestId: string; tabId?: number }

/** Retrying a `requestId` resumes the fork it began: its version, the file copy and the resent input each land once. */
export function forkChat(services: EngineServices, { version: parentId, entry, text, requestId, tabId }: ForkRequest, ctx: Context): Promise<number> {
	const { harness, chats, files, fileDeletes, models, now } = services;
	return chats.exclusive(parentId, ctx, async ({ chat, version }) => {
		const parent = await chats.conversation(parentId, ctx);
		const input = await inputAt(parent, entry, text, ctx);
		requireContentVision(models, (await harness.snapshot(AgentDoc, parent.id, ctx))?.model, input.content);

		const createVersion = async () => {
			const { items: [earlier] } = await parent.entries({ maxEntryId: (entry - 1) as EntryId, order: "descending" }, 1, undefined, ctx);
			const slot = await forkSlot(parent, chat.versions, version, entry, ctx);
			const createdAt = now();
			const init: ConversationInit = async (tx, id) => {
				// Override the as-of copy with the parent's selection in this commit.
				const agent = await tx.doc(AgentDoc, parent.id);
				await configure(tx, id, { model: agent.model, thinkingLevel: agent.thinkingLevel });
				const target = findVersion(await tx.doc(ChatsDoc), parentId)?.chat;
				if (!target) throw gone(parentId);
				target.versions.push({ id, createdAt, updatedAt: createdAt, fork: { parent: parentId, at: earlier?.id ?? null, slot, requestId } });
				target.current = id;
				await syncInstructions(tx, [{ id }]);
			};
			const options = { ownership: { kind: "ownerless" }, init } as const;
			return earlier ? parent.fork(earlier.id, options, ctx) : harness.createConversation(options, ctx);
		};
		const begun = chat.versions.find((item) => item.fork?.requestId === requestId);
		const target = begun && await harness.conversation(begun.id as ConversationId, ctx) || await createVersion();
		if (await harness.commit((tx) => tx.submissionByRequest(target.id, requestId), ctx)) return target.id;
		try {
			await copyWorkspace(files, parentId, target.id, now);
		} catch (error) {
			await fileDeletes.deleteConversations([target.id], (state) => {
				const found = findVersion(state, target.id);
				if (!found) return;
				found.chat.versions = found.chat.versions.filter((item) => item.id !== target.id);
				if (found.chat.current === target.id) found.chat.current = parentId;
			}, ctx);
			throw error;
		}
		await target.commit(async (tx) => {
			const { admitted } = await admitInput(services, tx, target, {
				type: "input", content: input.content, ...(input.entry ? { entry: input.entry } : {}), requestId,
			});
			if (admitted && tabId !== undefined) retarget(await tx.doc(TargetDoc, target.id), tabId, undefined);
		}, ctx);
		return target.id;
	});
}
