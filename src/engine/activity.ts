import {
	type ConversationDocToken, type ConversationId, type Harness, InboxDoc, type InboxState, type JsonObject, LiveDoc,
	type LiveState, type Observation, type TaskGraph, type TaskGraphNode, type WatchEnd,
} from "@earendil-works/pi-durable";
import type { ChatStatus } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT, type Context } from "../lib/chord.ts";
import { ApprovalsDoc } from "./approvals.ts";
import { groupOf, WorkspaceDoc, type WorkspaceChat } from "./docs.ts";
import { Published } from "./published.ts";

type ChatActivity = { id: number; group: number; status: ChatStatus };
export type ActivitySnapshot = { items: ChatActivity[] };
type Approvals = { items: readonly unknown[] };
type Docs = { live?: LiveState; inbox?: InboxState; approvals?: Approvals };
type Attached = { live?: Observation<Readonly<LiveState>>; inbox?: Observation<Readonly<InboxState>>; approvals?: Observation<Readonly<Approvals>> };

const MAX_REATTACH = 3;

const asConversation = (id: number): ConversationId => id as ConversationId;

export function chatStatus(docs: Docs | undefined, tasks: readonly TaskGraphNode[]): ChatStatus {
	if (docs?.approvals?.items.length) return "approval";
	const live = docs?.live;
	if (live?.generation?.retry || live?.compactions?.some((item) => item.retry)) return "retrying";
	const running = Boolean(live?.run || live?.compactions?.length)
		|| tasks.some((task) => task.state.status === "pending" || task.state.status === "running" || task.state.status === "completing");
	if (running) return "running";
	if (live?.compactionFailure || (live?.runFailure && live.runFailure.reason !== "aborted" && live.runFailure.reason !== "reset")) return "failed";
	if (docs?.inbox?.items.some((item) => item.mode === "steer" || item.mode === "followUp")
		|| tasks.some((task) => task.state.status === "waiting" || task.state.status === "sleeping")) return "waiting";
	return "idle";
}

interface ActivityOptions {
	readonly harness: Harness;
	readonly now: () => number;
	readonly onError: (error: unknown) => void;
}

export class ConversationActivity {
	readonly #options: ActivityOptions;
	readonly #published = new Published<ActivitySnapshot>({ items: [] });
	readonly #docs = new Map<number, Docs>();
	readonly #attached = new Map<number, Attached>();
	readonly #failures = new Map<number, number>();
	readonly #statuses = new Map<number, ChatStatus>();
	#graphObservation: Observation<TaskGraph> | undefined;
	#graph: TaskGraph = { tasks: {} };
	#chats: readonly WorkspaceChat[] = [];
	#syncTail: Promise<void> = Promise.resolve();
	#activityTail: Promise<void> = Promise.resolve();
	#closed = false;

	constructor(options: ActivityOptions) {
		this.#options = options;
	}

	async start(context: Context) {
		let graphRevision = 0;
		this.#graphObservation = await this.#options.harness.observeTaskGraph({
			advance: (call, ctx) => {
				if (call.kind !== "value") return;
				graphRevision++;
				this.#graph = call.value;
				this.#publish(ctx);
			},
			end: (end) => this.#report(end),
		}, context);
		if (graphRevision === 0) this.#graph = this.#graphObservation.value;
		this.#publish(context);
	}

	setChats(chats: readonly WorkspaceChat[], context: Context) {
		if (this.#closed) return;
		this.#chats = chats;
		this.#publish(context);
		this.#queueSync();
	}

	readonly observe = this.#published.observe.bind(this.#published);

	close() {
		if (this.#closed) return;
		this.#closed = true;
		this.#graphObservation?.detach();
		for (const id of [...this.#attached.keys()]) this.#detach(id);
		this.#published.close();
	}

	#queueSync() {
		if (this.#closed) return;
		this.#syncTail = this.#syncTail.then(() => this.#syncConversations()).catch((error) => {
			if (!this.#closed) this.#options.onError(error);
		});
	}

	#detach(id: number) {
		const attached = this.#attached.get(id);
		attached?.live?.detach();
		attached?.inbox?.detach();
		attached?.approvals?.detach();
		this.#attached.delete(id);
		this.#docs.delete(id);
	}

	#release(id: number, attached: Attached) {
		attached.live?.detach();
		attached.inbox?.detach();
		attached.approvals?.detach();
		if (this.#attached.get(id) !== attached) return;
		this.#attached.delete(id);
		this.#docs.delete(id);
	}

	async #syncConversations() {
		if (this.#closed) return;
		const wanted = new Set(this.#chats.map((chat) => chat.id));
		for (const id of [...this.#attached.keys()]) {
			if (wanted.has(id)) continue;
			this.#detach(id);
			this.#failures.delete(id);
			this.#statuses.delete(id);
		}
		for (const id of wanted) {
			if (this.#attached.has(id) || (this.#failures.get(id) ?? 0) >= MAX_REATTACH) continue;
			try {
				await this.#attach(id);
			} catch (error) {
				if (!this.#closed) this.#options.onError(error);
				this.#retry(id);
			}
		}
		this.#publish(BACKGROUND_CONTEXT);
	}

	async #attach(id: number) {
		const attached: Attached = {};
		const docs: Docs = {};
		this.#attached.set(id, attached);
		this.#docs.set(id, docs);
		const pending = [
			this.#observe(id, LiveDoc, (value, ctx) => { docs.live = value; this.#publish(ctx); }),
			this.#observe(id, InboxDoc, (value, ctx) => { docs.inbox = value; this.#publish(ctx); }),
			this.#observeApprovals(id, (value, ctx) => { docs.approvals = value; this.#publish(ctx); }),
		] as const;
		const [live, inbox, approvals] = await Promise.allSettled(pending);
		attached.live = live.status === "fulfilled" ? live.value : undefined;
		attached.inbox = inbox.status === "fulfilled" ? inbox.value : undefined;
		attached.approvals = approvals.status === "fulfilled" ? approvals.value : undefined;
		const failed = [live, inbox, approvals].filter((result): result is PromiseRejectedResult => result.status === "rejected");
		if (failed.length > 0) {
			this.#release(id, attached);
			this.#publish(BACKGROUND_CONTEXT);
			if (failed.length === 1) throw failed[0]!.reason;
			throw new AggregateError(failed.map((result) => result.reason), `Could not observe chat ${id}`);
		}
		if (this.#closed || !this.#chats.some((chat) => chat.id === id) || this.#attached.get(id) !== attached) {
			this.#release(id, attached);
			return;
		}
		this.#failures.delete(id);
		this.#publish(BACKGROUND_CONTEXT);
	}

	async #observe<T extends JsonObject>(
		id: number, token: ConversationDocToken<T>, accept: (value: Readonly<T>, context: Context) => void,
	): Promise<Observation<Readonly<T>> | undefined> {
		let revision = 0;
		const observation = await this.#options.harness.observeDoc(token, asConversation(id), {
			advance: (call, ctx) => {
				if (call.kind !== "value") return;
				revision++;
				accept(call.value, ctx);
			},
			end: (end) => this.#ended(id, end),
		}, BACKGROUND_CONTEXT);
		if (observation && revision === 0) accept(observation.value, BACKGROUND_CONTEXT);
		return observation;
	}

	async #observeApprovals(id: number, accept: (value: Readonly<Approvals>, context: Context) => void) {
		const existing = await this.#observe(id, ApprovalsDoc, accept);
		if (existing) return existing;
		await this.#options.harness.commit(async (tx) => { await tx.doc(ApprovalsDoc, asConversation(id)); }, BACKGROUND_CONTEXT);
		return this.#observe(id, ApprovalsDoc, accept);
	}

	#retry(id: number) {
		this.#failures.set(id, (this.#failures.get(id) ?? 0) + 1);
		this.#queueSync();
	}

	#ended(id: number, end: WatchEnd) {
		if (this.#closed) return;
		this.#report(end);
		if (!this.#attached.has(id)) return;
		this.#detach(id);
		this.#publish(BACKGROUND_CONTEXT);
		this.#retry(id);
	}

	#publish(context: Context) {
		if (this.#closed) return;
		const tasksByChat = new Map<number, TaskGraphNode[]>();
		for (const task of Object.values(this.#graph.tasks)) {
			const list = tasksByChat.get(task.conversationId as number) ?? [];
			list.push(task);
			tasksByChat.set(task.conversationId as number, list);
		}
		const items = this.#chats.map((chat) => ({
			id: chat.id, group: groupOf(chat),
			status: chatStatus(this.#docs.get(chat.id), tasksByChat.get(chat.id) ?? []),
		}));
		for (const { id, status } of items) {
			const previous = this.#statuses.get(id);
			this.#statuses.set(id, status);
			if (previous === "running" && status !== "running") this.#recordActivity(id);
		}
		const shown = this.#published.value.items;
		if (items.length === shown.length && items.every((item, index) => shown[index]?.id === item.id && shown[index].group === item.group && shown[index].status === item.status)) return;
		this.#published.set({ items }, context);
	}

	#recordActivity(id: number) {
		const at = this.#options.now();
		this.#activityTail = this.#activityTail.then(async () => {
			if (this.#closed) return;
			await this.#options.harness.commit(async (tx) => {
				const current = (await tx.doc(WorkspaceDoc)).chats.find((chat) => chat.id === id);
				if (current && current.updatedAt < at) current.updatedAt = at;
			}, BACKGROUND_CONTEXT);
		}).catch((error) => {
			if (!this.#closed) this.#options.onError(error);
		});
	}

	#report(end: WatchEnd) {
		if (!this.#closed && end.kind === "failed") this.#options.onError(end.error);
	}
}
