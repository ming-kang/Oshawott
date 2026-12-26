import {
	AgentDoc, type Conversation, type ConversationDocToken, type ConversationId, InboxDoc, type InboxItem, type JsonObject,
	type SubmissionId, type Tx,
} from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { Chat } from "../contracts/chat.ts";
import type { Principal } from "../contracts/hosts.ts";
import { cleanFileName } from "../lib/attachments.ts";
import type { Context, FacetHost } from "../lib/chord.ts";
import { problem } from "../lib/problems.ts";
import { resolvePath } from "../lib/workspace-path.ts";
import { admitInput } from "./admission.ts";
import { ApprovalsDoc, decideApproval } from "./approvals.ts";
import {
	attachmentPaths, inputForSend, inputForUpdate, type QueuedInput,
	requireContentVision, rollbackAttachments, safeAttachmentPath, storeAttachments,
} from "./attachments.ts";
import { findVersion, touchVersion } from "./chats.ts";
import { ChatsDoc, TargetDoc } from "./docs.ts";
import { invalid } from "./errors.ts";
import { type EngineServices, requirePanel } from "./facet-services.ts";
import { forgetTab, retarget, stillOpen } from "./target.ts";
import { titleOf } from "./titles.ts";
import { orFullProblem } from "./workspace-facet.ts";
import { ChatFiles, TMP } from "./workspace/chat-files.ts";
import { UserFiles } from "./workspace/user-files.ts";
import { chatRoot } from "./workspace/workspace.ts";

async function noteFirstInput(tx: Tx, id: number, title: string): Promise<{ named: boolean }> {
	const chat = findVersion(await tx.doc(ChatsDoc), id)?.chat;
	if (chat) chat.firstInput ??= title;
	return { named: chat?.name !== null };
}

export function serveChat(host: FacetHost<Principal>, services: EngineServices) {
	const { harness, chats, providers, fileDeletes, workspace } = services;
	const userFiles = new UserFiles(workspace);
	host.serve(Chat, ({ id }, principal, self) => {
		requirePanel(principal);
		const conversationId = id as ConversationId;
		const exclusive = <T>(ctx: Context, operation: (target: Conversation, chat: number) => Promise<T>) =>
			chats.exclusive(id, ctx, async ({ chat }) => operation(await chats.conversation(id, ctx), chat.id));
		const finishDeletes = (chat: number, ctx: Context) => fileDeletes.finishAttachments(chat, ctx).catch(services.onError);
		const withdrawInputs = (target: Conversation, chat: number, ctx: Context, only?: number): Promise<boolean> => target.commit(async (tx) => {
			const inbox = await tx.doc(InboxDoc, target.id);
			const withdraws = (item: InboxItem) => item.mode !== "write" && (only === undefined || item.id === only);
			const withdrawn = inbox.items.filter(withdraws);
			for (const item of withdrawn) tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
			await fileDeletes.recordAttachments(tx, chat, withdrawn.flatMap((item) => attachmentPaths(item as QueuedInput)));
			inbox.items = inbox.items.filter((item) => !withdraws(item));
			return withdrawn.length > 0;
		}, ctx);
		const view = self.follow((observer, ctx) => harness.observeConversation(conversationId, observer, ctx));
		const createAndFollowDoc = <T extends JsonObject>(token: ConversationDocToken<T>) => self.follow(async (observer, ctx) => {
			await harness.commit(async (tx) => { await tx.doc(token, conversationId); }, ctx);
			return harness.observeDoc(token, conversationId, observer, ctx);
		});
		const target = createAndFollowDoc(TargetDoc);
		const approvals = createAndFollowDoc(ApprovalsDoc);
		const openedTabs = async (ctx: Context) => {
			const opened = await harness.snapshot(TargetDoc, conversationId, ctx);
			if (!opened?.opened.length) return [];
			const [session, tabs] = await services.browser((browser) => Promise.all([browser.session(ctx), browser.listTabs(ctx)]));
			return stillOpen(opened, tabs, session).filter((tab) => !tab.active && !services.leases.heldByAnother(tab.tabId, conversationId));
		};
		const filesOf = async (ctx: Context) => new ChatFiles({ workspace, chat: (await chats.version(id, ctx)).chat.id, version: id });
		return {
			view,
			target: self.derive([target], ([value]) => value.tabId),
			approvals: self.derive([approvals], ([value]) => value.items.map(({ taskId: _taskId, place: _place, ...item }) => item)),
			send: ({ text, requestId, tabId, whenBusy, attachments = [] }, ctx) => exclusive(ctx, async (target, chat) => {
				if (!text.trim() && !attachments.length) throw problem("problem.empty");
				const known = await harness.commit((tx) => tx.submissionByRequest(target.id, requestId), ctx);
				if (known) return known.id;
				const prepared = await storeAttachments(workspace, chat, attachments, requestId);
				let kept = false;
				try {
					const { submissionId, admitted, named } = await target.commit(async (tx) => {
						const admission = await admitInput(services, tx, target, {
							type: "input", ...inputForSend(text, prepared), requestId, ...(whenBusy ? { whenBusy } : {}),
						});
						if (!admission.admitted) return { ...admission, named: true };
						if (tabId !== undefined) retarget(await tx.doc(TargetDoc, target.id), tabId, undefined);
						return { ...admission, ...await noteFirstInput(tx, id, titleOf(text.trim() || prepared.map((item) => item.name).join(", "))) };
					}, ctx);
					kept = admitted;
					if (!named) services.titles.schedule(id, submissionId);
					return submissionId;
				} finally {
					if (!kept) await rollbackAttachments(workspace, chat, prepared);
				}
			}),
			updateQueued: ({ id: submissionId, text, whenBusy, requestId, attachments = [], removeAttachments = [] }, ctx) => exclusive(ctx, async (target, chat) => {
				if (text === undefined && whenBusy === undefined && !attachments.length && !removeAttachments.length) return invalid("Nothing to update.");
				if (attachments.length && !requestId) return invalid("Attachment edits need a request ID.");
				for (const path of removeAttachments) safeAttachmentPath(path);
				const removed = new Set(removeAttachments);
				const prepared = await storeAttachments(workspace, chat, attachments, requestId ?? `edit-${submissionId}`);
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
							await fileDeletes.recordAttachments(tx, chat, [...removed].filter((path) => !added.has(path)));
						}
						if (whenBusy !== undefined) item.mode = whenBusy;
						return "updated" as const;
					}, ctx);
				} finally {
					if (result !== "updated") await rollbackAttachments(workspace, chat, prepared);
				}
				await finishDeletes(chat, ctx);
				return result;
			}),
			cancelQueued: ({ id: submissionId }, ctx) => exclusive(ctx, async (target, chat) => {
				if (!await withdrawInputs(target, chat, ctx, submissionId)) {
					return await harness.abortSubmission(submissionId as SubmissionId, ctx, conversationId);
				}
				await finishDeletes(chat, ctx);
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
			abort: (ctx) => exclusive(ctx, async (target, chat) => {
				await withdrawInputs(target, chat, ctx);
				await target.abort(ctx);
				await finishDeletes(chat, ctx);
				return null;
			}),
			reset: (ctx) => exclusive(ctx, async (target, chat) => {
				await withdrawInputs(target, chat, ctx);
				await target.abort(ctx);
				await target.reset(undefined, ctx);
				await harness.commit(async (tx) => {
					(await tx.doc(ApprovalsDoc, target.id)).items = [];
					await touchVersion(tx, id, services.now());
				}, ctx);
				await finishDeletes(chat, ctx);
				return null;
			}),
			configure: (input, ctx) => exclusive(ctx, async (target) => {
				await providers.configure(target, input, ctx);
				return null;
			}),
			entries: async ({ query, limit, cursor }, ctx) => (await chats.conversation(id, ctx)).entries(query, limit, cursor, ctx),
			openFile: async ({ path }, ctx) => {
				const files = await filesOf(ctx);
				const opened = await files.openedFile(path, ctx);
				if (opened.ok) return opened.value;
				if (opened.error.code !== "not_found") throw opened.error;
				const place = await files.moved(path);
				return place ? getOrThrow(await files.openedFile(place, ctx)) : null;
			},
			openedTabs: async (ctx) => (await openedTabs(ctx)).map(({ tabId, title, url }) => ({ tabId, title, url })),
			closeTabs: ({ tabIds }, ctx) => exclusive(ctx, async (target) => {
				for (const { tabId } of (await openedTabs(ctx)).filter((tab) => tabIds.includes(tab.tabId))) {
					await services.browser((browser) => browser.closeTab({ tabId }, ctx));
					await target.commit(async (tx) => forgetTab(await tx.doc(TargetDoc, target.id), tabId), ctx);
				}
				return null;
			}),
			keepFile: async ({ path, name }, ctx) => {
				const { chat } = await chats.version(id, ctx);
				const resolved = resolvePath("/", path);
				const own = resolved.startsWith(`${TMP}/`) ? resolved : safeAttachmentPath(path);
				return orFullProblem(userFiles.keep(chatRoot(chat.id) + own, cleanFileName(name)));
			},
		};
	});
}
