import { AgentDoc, configure, type Conversation, type ConversationId, type ConversationInit, type EntryId, type Harness } from "@earendil-works/pi-durable";
import { Workspace } from "../contracts/chat.ts";
import type { Principal } from "../contracts/hosts.ts";
import { USER_ENTRY, userInput } from "../lib/attachments.ts";
import { ChordError, type Context, type FacetHost } from "../lib/chord.ts";
import { admitInput } from "./admission.ts";
import { inputForUpdate, requireContentVision } from "./attachments.ts";
import { WorkspaceDoc } from "./docs.ts";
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

export function serveWorkspace(host: FacetHost<Principal>, services: FacetServices) {
	const { harness, providers } = services;
	const invalid = (message: string): never => {
		throw new ChordError({ code: "invalid", reason: "args", message });
	};

	host.serve(Workspace, (_params, principal, self) => {
		if (principal.kind !== "panel") forbidden();
		const workspace = self.follow((observer, ctx) => harness.observeDoc(WorkspaceDoc, observer, ctx));
		const activity = self.follow((observer) => services.activity.observe(observer));
		const providerList = self.follow((observer) => providers.observe(observer));
		const logins = self.follow((observer) => services.logins.observe(observer));
		self.onLive(() => void providers.discoverMissing().catch(services.onError));
		return {
			chats: self.derive([workspace, activity], ([value, activity]) => value.chats.map((chat) => ({
				id: chat.id, title: chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt,
				status: activity.items.find((item) => item.id === chat.id)?.status ?? "idle",
			}))),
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
			deleteChat: ({ id }, ctx) => services.chatLine.run(id, async () => {
				await deleteChatFiles(harness, services.files, id, ctx);
				return null;
			}),
			renameChat: ({ id, title }, ctx) => services.chatLine.run(id, async () => {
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
			}),
			forkChat: ({ id, entry, title, text, requestId }, ctx) => services.chatLine.run(id, async () => {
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
					const init: ConversationInit = async (tx, conversationId) => {
						const doc = await tx.doc(WorkspaceDoc);
						// Override the as-of copy with the parent's selection in this commit.
						const agent = await tx.doc(AgentDoc, parent.id);
						await configure(tx, conversationId, { model: agent.model, thinkingLevel: agent.thinkingLevel });
						doc.chats.push({
							id: conversationId, title, createdAt, updatedAt: createdAt, titleSource: "manual", titleInitialized: true,
							...(summary.fallbackTitle !== undefined ? { fallbackTitle: summary.fallbackTitle } : {}),
							forkRequestId: requestId,
						});
						await writeInstructions(tx, undefined, conversationId);
					};
					const earlier = await parent.entries({ maxEntryId: (entry - 1) as EntryId, order: "descending" }, 1, undefined, ctx);
					const at = earlier.items[0]?.id;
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
					await deleteChatFiles(harness, services.files, newId, ctx);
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
			removeCredential: async ({ provider }) => {
				await providers.removeCredential(provider);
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
			deleteProvider: async ({ provider }, ctx) => {
				await providers.remove(provider, ctx);
				return null;
			},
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
