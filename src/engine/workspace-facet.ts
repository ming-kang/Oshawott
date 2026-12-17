import {
	AgentDoc, configure, type Conversation, type ConversationId, type ConversationInit, type Cursor, type EntryId, type EntryRecord, type Harness,
} from "@earendil-works/pi-durable";
import { type ChatFork, type ChatStatus, type ChatSummary, Workspace } from "../contracts/chat.ts";
import type { Principal } from "../contracts/hosts.ts";
import { USER_ENTRY, userInput } from "../lib/attachments.ts";
import { ChordError, type Context, type FacetHost } from "../lib/chord.ts";
import { admitInput } from "./admission.ts";
import { inputForUpdate, requireContentVision } from "./attachments.ts";
import { WorkspaceDoc, type WorkspaceChat } from "./docs.ts";
import { type FacetServices, forbidden, gone } from "./facet-services.ts";
import { copyChatFiles, deleteChatFiles } from "./files-lifecycle.ts";
import { currentInstructions, writeInstructions } from "./instructions.ts";
import { titleOf } from "./titles.ts";

async function firstFallbackTitle(harness: Harness, id: number, ctx: Context): Promise<string> {
	const conversation = await harness.conversation(id as ConversationId, ctx);
	if (!conversation) return "";
	const page = await conversation.entries({ order: "ascending" }, 50, undefined, ctx);
	for (const entry of page.items) {
		const message = entry.model?.find((message) => message.role === "user");
		if (message?.role !== "user") continue;
		const input = userInput(entry, message.content);
		const title = titleOf(input.text || input.attachments.map((item) => item.name).join(", "));
		if (title) return title;
	}
	return "";
}

const isUserEntry = (entry: EntryRecord) => entry.kind === "pi.user" || entry.kind === USER_ENTRY;
const groupOf = (chat: WorkspaceChat) => chat.group ?? chat.id;

/** Each chat as the list shows it: under its group's title, with the version the group shows marked. */
function summaries(chats: readonly WorkspaceChat[], statusOf: (id: number) => ChatStatus): ChatSummary[] {
	const byId = new Map(chats.map((chat) => [chat.id, chat]));
	const shown = new Map<number, WorkspaceChat>();
	for (const chat of chats) {
		const group = groupOf(chat);
		const current = shown.get(group);
		if (!current || chat.updatedAt > current.updatedAt) shown.set(group, chat);
	}
	for (const [group, chat] of shown) {
		const chosen = byId.get(group)?.shown;
		const member = chosen === undefined ? undefined : byId.get(chosen);
		if (member && groupOf(member) === group) shown.set(group, member); else shown.set(group, chat);
	}
	return chats.map((chat) => {
		const group = groupOf(chat);
		return {
			id: chat.id, title: byId.get(group)?.title ?? chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt,
			status: statusOf(chat.id), group, shown: shown.get(group) === chat, fork: chat.fork ?? null,
		};
	});
}

/** The first user input in `conversation`'s history after entry `at` (from the start when null). */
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

/**
 * The original input a new version of user entry `entry` of `parent` replaces: an input a version resent is a version
 * of what that version replaced, and an entry a version inherited belongs to the chat it came from. Every ancestor's
 * entries up to the fork point are in `conversation`'s own history, under the same ids.
 */
async function versionSlot(conversation: Conversation, chats: readonly WorkspaceChat[], parent: number, entry: number, ctx: Context): Promise<ChatFork["slot"]> {
	let chat = chats.find((item) => item.id === parent);
	while (chat?.fork) {
		const { at, slot } = chat.fork;
		if (at !== null && entry <= at) {
			const from = chats.find((item) => item.id === chat!.fork!.parent);
			if (!from) break;
			chat = from;
			continue;
		}
		if (await firstUserAfter(conversation, at, ctx) === entry) return slot;
		break;
	}
	return { chat: chat?.id ?? parent, entry };
}

export function serveWorkspace(host: FacetHost<Principal>, services: FacetServices) {
	const { harness, providers } = services;
	const invalid = (message: string): never => {
		throw new ChordError({ code: "invalid", reason: "args", message });
	};

	// Fork and deletion change group membership. Always take the root line first, then the
	// requested version's line, and read membership again under the lock before mutating it.
	const changeVersions = async <T>(id: number, ctx: Context, operation: () => Promise<T>) => {
		const chat = (await harness.snapshot(WorkspaceDoc, ctx))?.chats.find((item) => item.id === id);
		const group = chat ? groupOf(chat) : id;
		return services.chatLine.run(group, () => group === id ? operation() : services.chatLine.run(id, operation));
	};

	const rename = (id: number, title: string, ctx: Context) => services.chatLine.run(id, async () => {
		const next = title.trim();
		const existing = await harness.snapshot(WorkspaceDoc, ctx);
		const summary = existing?.chats.find((chat) => chat.id === id);
		if (!summary) throw gone(id);
		const fallback = next || summary.fallbackTitle !== undefined
			? "" : await firstFallbackTitle(harness, id, ctx);
		await harness.commit(async (tx) => {
			const doc = await tx.doc(WorkspaceDoc);
			const current = doc.chats.find((chat) => chat.id === id);
			if (!current) throw gone(id);
			// An empty manual title shows the fallback; before the first message there is none yet, and the first
			// send fills it in while the title stays manual, so no title is ever generated for it.
			current.title = next || (current.fallbackTitle ?? fallback);
			current.titleSource = "manual";
		}, ctx);
		return null;
	});

	host.serve(Workspace, (_params, principal, self) => {
		if (principal.kind !== "panel") forbidden();
		const workspace = self.follow((observer, ctx) => harness.observeDoc(WorkspaceDoc, observer, ctx));
		const activity = self.follow((observer) => services.activity.observe(observer));
		const providerList = self.follow((observer) => providers.observe(observer));
		const logins = self.follow((observer) => services.logins.observe(observer));
		self.onLive(() => void providers.discoverMissing().catch(services.onError));
		return {
			chats: self.derive([workspace, activity], ([value, activity]) =>
				summaries(value.chats, (id) => activity.items.find((item) => item.id === id)?.status ?? "idle")),
			defaultModel: self.derive([workspace], ([value]) => value.defaultModel),
			defaultThinkingLevel: self.derive([workspace], ([value]) => value.defaultThinkingLevel),
			busyMode: self.derive([workspace], ([value]) => value.busyMode),
			preferences: self.derive([workspace], ([value]) => value.preferences),
			instructions: self.derive([workspace], ([value]) => currentInstructions(value)),
			providers: self.derive([providerList], ([value]) => value.list),
			logins: self.derive([logins], ([value]) => value.items),
			createChat: async ({ title }, ctx) => {
				const initialTitle = title?.trim() ?? "";
				const createdAt = services.now();
				const conversation = await harness.createConversation({
					ownership: { kind: "ownerless" },
					// Registered in the creating commit: no conversation exists without its Workspace entry.
					init: async (tx, conversationId) => {
						const doc = await tx.doc(WorkspaceDoc);
						await configure(tx, conversationId, { model: doc.defaultModel, thinkingLevel: doc.defaultThinkingLevel });
						doc.chats.push({
							id: conversationId, title: initialTitle, createdAt, updatedAt: createdAt,
							titleSource: initialTitle ? "manual" : "fallback",
						});
						// Read on the creation line: a concurrent global edit cannot leave this new chat with stale instructions.
						await writeInstructions(tx, undefined, conversationId);
					},
				}, ctx);
				return conversation.id;
			},
			deleteChat: ({ id }, ctx) => changeVersions(id, ctx, async () => {
				const chats = (await harness.snapshot(WorkspaceDoc, ctx))?.chats ?? [];
				const chat = chats.find((item) => item.id === id);
				const versions = chat ? chats.filter((item) => groupOf(item) === groupOf(chat)).map((item) => item.id) : [id];
				await deleteChatFiles(harness, services.files, versions, ctx);
				return null;
			}),
			renameChat: async ({ id, title }, ctx) => {
				const chat = (await harness.snapshot(WorkspaceDoc, ctx))?.chats.find((item) => item.id === id);
				if (!chat) throw gone(id);
				return rename(groupOf(chat), title, ctx);
			},
			forkChat: ({ id, entry, text, requestId }, ctx) => changeVersions(id, ctx, async () => {
				const workspace = await harness.snapshot(WorkspaceDoc, ctx);
				const summary = workspace?.chats.find((chat) => chat.id === id);
				if (!summary) throw gone(id);
				const parent = await harness.conversation(id as ConversationId, ctx);
				if (!parent) throw gone(id);
				const found = await parent.entries({ minEntryId: entry, maxEntryId: entry }, 1, undefined, ctx);
				const record = found.items[0];
				if (!record || (record.kind !== "pi.user" && record.kind !== USER_ENTRY)) return invalid("Not a user message.");
				const message = record.model?.find((item) => item.role === "user");
				// Rebuild the input from the entry; image blocks come along with the model content, attachment bytes stay
				// at their paths. An invalid result (empty, no attachments) fails before any chat exists.
				const input = inputForUpdate(
					{
						content: message?.role === "user" ? message.content : "",
						...(record.kind === USER_ENTRY ? { entry: { kind: record.kind, data: record.data } } : {}),
					},
					text, [], new Set(),
				);
				// The creating commit records `requestId` on the summary, so a retried call converges on the same chat:
				// the files copy and the resend below are both idempotent.
				let target: Conversation | undefined;
				const parentAgent = await harness.snapshot(AgentDoc, parent.id, ctx);
				requireContentVision(services.models, parentAgent?.model, input.content);
				const forked = workspace!.chats.find((chat) => chat.forkRequestId === requestId)?.id;
				if (forked !== undefined) target = await harness.conversation(forked as ConversationId, ctx);
				if (!target) {
					const createdAt = services.now();
					const earlier = await parent.entries({ maxEntryId: (entry - 1) as EntryId, order: "descending" }, 1, undefined, ctx);
					const at = earlier.items[0]?.id;
					const slot = await versionSlot(parent, workspace!.chats, id, entry, ctx);
					const group = groupOf(summary);
					const init: ConversationInit = async (tx, conversationId) => {
						const doc = await tx.doc(WorkspaceDoc);
						// Override the as-of copy with the parent's selection in this commit.
						const agent = await tx.doc(AgentDoc, parent.id);
						await configure(tx, conversationId, { model: agent.model, thinkingLevel: agent.thinkingLevel });
						const root = doc.chats.find((chat) => chat.id === group);
						doc.chats.push({
							id: conversationId, title: root?.title ?? summary.title, createdAt, updatedAt: createdAt, titleSource: "manual", titleInitialized: true,
							...(summary.fallbackTitle !== undefined ? { fallbackTitle: summary.fallbackTitle } : {}),
							forkRequestId: requestId, group, fork: { parent: id, at: at ?? null, slot },
						});
						if (root) root.shown = conversationId;
						await writeInstructions(tx, undefined, conversationId);
					};
					target = at === undefined
						? await harness.createConversation({ ownership: { kind: "ownerless" }, init }, ctx)
						: await parent.fork(at, { ownership: { kind: "ownerless" }, init }, ctx);
				}
				const newId = target.id;
				// A placed input means an earlier call completed; the copy always precedes it.
				const placed = await harness.commit((tx) => tx.submissionByRequest(target.id, requestId), ctx);
				if (placed) return newId;
				try {
					await copyChatFiles(services.files, id, newId, services.now);
				} catch (error) {
					await deleteChatFiles(harness, services.files, [newId], ctx);
					throw error;
				}
				// Recheck inside the commit: a resume may find the same request already admitted.
				await target.commit(async (tx) => {
					await admitInput(services, tx, target, newId, {
						type: "input", content: input.content, ...(input.entry ? { entry: input.entry } : {}), requestId,
					}, requestId);
				}, ctx);
				return newId;
			}),
			showVersion: async ({ id }, ctx) => {
				await harness.commit(async (tx) => {
					const doc = await tx.doc(WorkspaceDoc);
					const chat = doc.chats.find((item) => item.id === id);
					if (!chat) throw gone(id);
					const root = doc.chats.find((item) => item.id === groupOf(chat));
					if (root && root.shown !== id) root.shown = id;
				}, ctx);
				return null;
			},
			setPreference: async ({ key, enabled }, ctx) => {
				await harness.commit(async (tx) => { (await tx.doc(WorkspaceDoc)).preferences[key] = enabled; }, ctx);
				return null;
			},
			setInstructions: ({ instructions }, ctx) => harness.commit((tx) => writeInstructions(tx, { text: instructions }), ctx),
			resetInstructions: (ctx) => harness.commit((tx) => writeInstructions(tx, { text: undefined }), ctx),
			setApiKey: async ({ provider, key }) => {
				await providers.setApiKey(provider, key);
				return null;
			},
			removeCredential: async ({ provider, replacement }, ctx) => {
				await providers.removeCredential(provider, replacement, ctx);
				return null;
			},
			startLogin: async ({ provider }) => {
				try {
					return services.logins.start(provider);
				} catch (error) {
					return invalid((error as Error).message);
				}
			},
			answerLogin: async ({ id, promptId, value }) => {
				try {
					services.logins.answer(id, promptId, value);
				} catch (error) {
					invalid((error as Error).message);
				}
				return null;
			},
			cancelLogin: async ({ id }) => {
				services.logins.cancel(id);
				return null;
			},
			dismissLogin: async ({ id }) => {
				services.logins.dismiss(id);
				return null;
			},
			saveProvider: async ({ profile, key }, ctx) => {
				await providers.save(profile, key, ctx);
				return null;
			},
			deleteProvider: async ({ provider, replacement }, ctx) => {
				await providers.remove(provider, replacement, ctx);
				return null;
			},
			providerUsage: ({ provider }, ctx) => providers.usage(provider, ctx),
			refreshProvider: async ({ provider }) => {
				await providers.refresh(provider);
				return null;
			},
			probeModels: async (input) => providers.probeModels(input),
			setDefaultConfiguration: async (input, ctx) => {
				await providers.setDefault(input, ctx);
				return null;
			},
			setBusyMode: async (mode, ctx) => {
				await harness.commit(async (tx) => {
					(await tx.doc(WorkspaceDoc)).busyMode = mode;
				}, ctx);
				return null;
			},
		};
	});
}
