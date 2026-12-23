import {
	AgentDoc, type Conversation, type ConversationDocToken, type ConversationId, InboxDoc, type InboxItem, type JsonObject,
	type SubmissionId, type Tx,
} from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { Chat } from "../contracts/chat.ts";
import type { Principal } from "../contracts/hosts.ts";
import { ChordError, type Context, type FacetHost } from "../lib/chord.ts";
import { problem } from "../lib/problems.ts";
import { admitInput } from "./admission.ts";
import { ApprovalsDoc, decideApproval, forgetAllowedSites } from "./approvals.ts";
import {
	attachmentPaths, inputForSend, inputForUpdate, type QueuedInput,
	requireContentVision, rollbackAttachments, safeAttachmentPath, storeAttachments,
} from "./attachments.ts";
import { findVersion, touchVersion } from "./chats.ts";
import { ChatsDoc, SettingsDoc, TargetDoc } from "./docs.ts";
import { invalid } from "./errors.ts";
import { type EngineServices, requirePanel } from "./facet-services.ts";
import { resolvePath, WORKSPACE } from "./file-store.ts";
import { ChatFiles } from "./files.ts";
import { retarget } from "./target.ts";
import { titleOf } from "./titles.ts";

/** Returns whether it was the chat's first input. */
async function noteFirstInput(tx: Tx, id: number, title: string): Promise<boolean> {
	const chat = findVersion(await tx.doc(ChatsDoc), id)?.chat;
	if (!chat || chat.firstInput !== null) return false;
	chat.firstInput = title;
	return true;
}

export function serveChat(host: FacetHost<Principal>, services: EngineServices) {
	const { harness, chats, providers, fileDeletes } = services;
	host.serve(Chat, ({ id }, principal, self) => {
		requirePanel(principal);
		const conversationId = id as ConversationId;
		const exclusive = <T>(ctx: Context, operation: (target: Conversation) => Promise<T>) =>
			chats.exclusive(id, ctx, async () => operation(await chats.conversation(id, ctx)));
		const finishDeletes = (ctx: Context) => fileDeletes.finishAttachments(id, ctx).catch(services.onError);
		const withdrawInputs = (target: Conversation, ctx: Context, only?: number): Promise<boolean> => target.commit(async (tx) => {
			const inbox = await tx.doc(InboxDoc, target.id);
			const withdraws = (item: InboxItem) => item.mode !== "write" && (only === undefined || item.id === only);
			const withdrawn = inbox.items.filter(withdraws);
			for (const item of withdrawn) tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
			await fileDeletes.recordAttachments(tx, id, withdrawn.flatMap((item) => attachmentPaths(item as QueuedInput)));
			inbox.items = inbox.items.filter((item) => !withdraws(item));
			return withdrawn.length > 0;
		}, ctx);
		const view = self.follow((observer, ctx) => harness.observeConversation(conversationId, observer, ctx));
		/** Durable follows only an existing document. */
		const followDoc = <T extends JsonObject>(token: ConversationDocToken<T>) => self.follow(async (observer, ctx) => {
			await harness.commit(async (tx) => { await tx.doc(token, conversationId); }, ctx);
			return harness.observeDoc(token, conversationId, observer, ctx);
		});
		const target = followDoc(TargetDoc);
		const approvals = followDoc(ApprovalsDoc);
		const files = new ChatFiles(services.files, id, services.now);
		const inWorkspace = (path: string) => {
			const resolved = resolvePath(WORKSPACE, path);
			if (!resolved.startsWith(`${WORKSPACE}/`)) throw new ChordError({ code: "forbidden", message: `Not a file of this chat: ${path}` });
			return resolved;
		};
		return {
			view,
			target: self.derive([target], ([value]) => value.tabId),
			approvals: self.derive([approvals], ([value]) => value.items.map(({ taskId: _taskId, ...item }) => item)),
			send: ({ text, requestId, tabId, whenBusy, attachments = [] }, ctx) => exclusive(ctx, async (target) => {
				if (!text.trim() && !attachments.length) throw problem("problem.empty");
				const known = await harness.commit((tx) => tx.submissionByRequest(target.id, requestId), ctx);
				if (known) return known.id;
				const prepared = await storeAttachments(services.files, id, attachments, services.now, requestId);
				let kept = false;
				try {
					const { submissionId, admitted, untitled } = await target.commit(async (tx) => {
						const admission = await admitInput(services, tx, target, {
							type: "input", ...inputForSend(text, prepared), requestId, ...(whenBusy ? { whenBusy } : {}),
						});
						if (!admission.admitted) return { ...admission, untitled: false };
						if (tabId !== undefined) retarget(await tx.doc(TargetDoc, target.id), tabId, undefined);
						const first = await noteFirstInput(tx, id, titleOf(text.trim() || prepared.map((item) => item.name).join(", ")));
						return { ...admission, untitled: first && (await tx.doc(SettingsDoc)).preferences.autoTitle };
					}, ctx);
					kept = admitted;
					if (untitled) services.titles.schedule(id, submissionId);
					return submissionId;
				} finally {
					if (!kept) await rollbackAttachments(services.files, id, prepared);
				}
			}),
			updateQueued: ({ id: submissionId, text, whenBusy, requestId, attachments = [], removeAttachments = [] }, ctx) => exclusive(ctx, async (target) => {
				if (text === undefined && whenBusy === undefined && !attachments.length && !removeAttachments.length) return invalid("Nothing to update.");
				if (attachments.length && !requestId) return invalid("Attachment edits need a request ID.");
				for (const path of removeAttachments) safeAttachmentPath(path);
				const removed = new Set(removeAttachments);
				const prepared = await storeAttachments(services.files, id, attachments, services.now,
					requestId ?? `edit-${submissionId}`, removeAttachments);
				let result: "updated" | "not_found" = "not_found";
				try {
					result = await target.commit(async (tx) => {
						const inbox = await tx.doc(InboxDoc, target.id);
						const item = inbox.items.find((item) => item.id === submissionId);
						if (!item || item.mode === "write") return "not_found" as const;
						if (text !== undefined || prepared.length || removed.size) {
							const next = inputForUpdate(item as QueuedInput, text, prepared, removed);
							const agent = await tx.doc(AgentDoc, target.id);
							requireContentVision(services.models, agent.model, next.content, true);
							item.content = next.content as typeof item.content;
							if (next.entry) item.entry = next.entry as typeof item.entry;
							else delete item.entry;
							const added = new Set(prepared.map((attachment) => attachment.path));
							await fileDeletes.recordAttachments(tx, id, [...removed].filter((path) => !added.has(path)));
						}
						if (whenBusy !== undefined) item.mode = whenBusy;
						return "updated" as const;
					}, ctx);
				} finally {
					if (result !== "updated") await rollbackAttachments(services.files, id, prepared);
				}
				await finishDeletes(ctx);
				return result;
			}),
			cancelQueued: ({ id: submissionId }, ctx) => exclusive(ctx, async (target) => {
				if (!await withdrawInputs(target, ctx, submissionId)) {
					return await harness.abortSubmission(submissionId as SubmissionId, ctx, conversationId);
				}
				await finishDeletes(ctx);
				return "aborted" as const;
			}),
			continueQueued: (ctx) => exclusive(ctx, async (target) => {
				const [inbox, agent] = await Promise.all([
					harness.snapshot(InboxDoc, conversationId, ctx), harness.snapshot(AgentDoc, conversationId, ctx),
				]);
				for (const item of inbox?.items ?? []) {
					if (item.mode !== "write") requireContentVision(services.models, agent?.model, item.content, true);
				}
				return (await target.submit({ type: "continue" }, ctx)).id;
			}),
			decide: async ({ id: approval, decision }, ctx) => {
				await decideApproval(harness, conversationId, approval, decision, ctx);
				return null;
			},
			abort: (ctx) => exclusive(ctx, async (target) => {
				await withdrawInputs(target, ctx);
				await target.abort(ctx);
				await finishDeletes(ctx);
				return null;
			}),
			reset: (ctx) => exclusive(ctx, async (target) => {
				await withdrawInputs(target, ctx);
				await target.abort(ctx);
				await target.reset(undefined, ctx);
				await harness.commit(async (tx) => {
					await forgetAllowedSites(tx, target.id);
					await touchVersion(tx, id, services.now());
				}, ctx);
				await finishDeletes(ctx);
				return null;
			}),
			configure: (input, ctx) => exclusive(ctx, async (target) => {
				await providers.configure(target, input, ctx);
				return null;
			}),
			entries: async ({ query, limit, cursor }, ctx) => (await chats.conversation(id, ctx)).entries(query, limit, cursor, ctx),
			files: async (ctx) => {
				await chats.version(id, ctx);
				return [...getOrThrow(await files.workspaceFiles(ctx))];
			},
			readFile: async ({ path }, ctx) => {
				await chats.version(id, ctx);
				return getOrThrow(await files.readBinaryFile(inWorkspace(path), ctx));
			},
			uploadFile: ({ name, data }, ctx) => exclusive(ctx, async () => getOrThrow(await files.uploadFile(name, data, ctx))),
			removeFiles: ({ files: selected }, ctx) => exclusive(ctx, async () => getOrThrow(await files.removeWorkspaceFiles(selected, ctx))),
		};
	});
}
