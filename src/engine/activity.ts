import {
	type ConversationDocToken, type ConversationId, type Harness, InboxDoc, type InboxState, type JsonObject, LiveDoc,
	type LiveState, type Observation, type TaskGraph, type TaskGraphNode, type WatchEnd,
} from "@earendil-works/pi-durable";
import type { ChatNews, ChatStatus } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT, type Context } from "../lib/chord.ts";
import { ApprovalsDoc } from "./approvals.ts";
import { touchVersion } from "./chats.ts";
import type { ChatRecord } from "./docs.ts";
import { follow } from "./follow.ts";
import { Published } from "./published.ts";

type VersionActivity = { id: number; chat: number; status: ChatStatus };
export type ActivitySnapshot = { items: VersionActivity[] };
type Docs = { live?: Readonly<LiveState>; inbox?: Readonly<InboxState>; approvals?: { readonly items: readonly unknown[] } };
type Attached = { readonly docs: Docs; readonly observations: { detach(): void }[]; complete?: true };

const MAX_REATTACH = 3;

export function chatStatus(docs: Docs | undefined, tasks: readonly TaskGraphNode[]): ChatStatus {
	if (docs?.approvals?.items.length) return "approval";
	const live = docs?.live;
	if (live?.generation?.retry || live?.compactions?.some((item) => item.retry)) return "retrying";
	const running = Boolean(live?.run || live?.compactions?.length)
		|| tasks.some((task) => task.state.status === "pending" || task.state.status === "running" || task.state.status === "completing");
	if (running) return "running";
	if (live?.runFailure && live.runFailure.reason !== "aborted" && live.runFailure.reason !== "reset") return "failed";
	if (docs?.inbox?.items.some((item) => item.mode === "steer" || item.mode === "followUp")
		|| tasks.some((task) => task.state.status === "waiting" || task.state.status === "sleeping")) return "waiting";
	return "idle";
}

function newsOf(before: ChatStatus, now: ChatStatus): ChatNews | undefined {
	if (before !== "running" && before !== "retrying") return undefined;
	return now === "idle" ? "done" : now === "failed" || now === "approval" ? now : undefined;
}

interface ActivityOptions {
	readonly harness: Harness;
	readonly now: () => number;
	readonly onNews: (version: number, news: ChatNews) => void;
	readonly onError: (error: unknown) => void;
}

export class ConversationActivity {
	readonly #options: ActivityOptions;
	readonly #published = new Published<ActivitySnapshot>({ items: [] });
	readonly #attached = new Map<number, Attached>();
	readonly #failures = new Map<number, number>();
	readonly #statuses = new Map<number, { status: ChatStatus; complete: boolean }>();
	#graphObservation: Observation<TaskGraph> | undefined;
	#graph: TaskGraph = { tasks: {} };
	#versions: readonly { id: number; chat: number }[] = [];
	#syncTail: Promise<void> = Promise.resolve();
	#activityTail: Promise<void> = Promise.resolve();
	#closed = false;

	constructor(options: ActivityOptions) {
		this.#options = options;
	}

	async start(context: Context) {
		this.#graphObservation = await follow<TaskGraph>(
			(observer) => this.#options.harness.observeTaskGraph(observer, context),
			(graph, ctx) => {
				this.#graph = graph;
				this.#publish(ctx);
			},
			(end) => this.#report(end), context,
		);
	}

	setChats(chats: readonly ChatRecord[], context: Context) {
		if (this.#closed) return;
		this.#versions = chats.flatMap((chat) => chat.versions.map(({ id }) => ({ id, chat: chat.id })));
		this.#publish(context);
		this.#queueSync();
	}

	/** Whether its run goes on, be it waiting for the user or for a retry. */
	running(id: number): boolean {
		const status = this.#statuses.get(id)?.status;
		return status === "running" || status === "retrying" || status === "approval";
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

	#detach(id: number, attached = this.#attached.get(id)) {
		for (const observation of attached?.observations.splice(0) ?? []) observation.detach();
		if (this.#attached.get(id) === attached) this.#attached.delete(id);
	}

	async #syncConversations() {
		if (this.#closed) return;
		const wanted = new Set(this.#versions.map((version) => version.id));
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
		const attached: Attached = { docs: {}, observations: [] };
		this.#attached.set(id, attached);
		const observe = async <T extends JsonObject>(token: ConversationDocToken<T>, accept: (value: Readonly<T>) => void) => {
			const observation = await follow<Readonly<T>>(
				(observer) => this.#options.harness.observeDoc(token, id as ConversationId, observer, BACKGROUND_CONTEXT),
				(value, ctx) => {
					accept(value);
					this.#publish(ctx);
				},
				(end) => this.#ended(id, end), BACKGROUND_CONTEXT,
			);
			if (observation) attached.observations.push(observation);
			return observation;
		};
		const { docs } = attached;
		const observeApprovals = async () => {
			const accept = (value: Docs["approvals"]) => { docs.approvals = value; };
			if (await observe(ApprovalsDoc, accept)) return;
			await this.#options.harness.commit(async (tx) => { await tx.doc(ApprovalsDoc, id as ConversationId); }, BACKGROUND_CONTEXT);
			await observe(ApprovalsDoc, accept);
		};
		const results = await Promise.allSettled([
			observe(LiveDoc, (value) => { docs.live = value; }), observe(InboxDoc, (value) => { docs.inbox = value; }), observeApprovals(),
		]);
		const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason as unknown] : []);
		const stale = this.#closed || this.#attached.get(id) !== attached || !this.#versions.some((version) => version.id === id);
		if (failures.length || stale) this.#detach(id, attached);
		if (failures.length === 1) throw failures[0];
		if (failures.length) throw new AggregateError(failures, `Could not observe chat ${id}`);
		if (stale) return;
		attached.complete = true;
		this.#failures.delete(id);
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
		const tasksByVersion = new Map<number, TaskGraphNode[]>();
		for (const task of Object.values(this.#graph.tasks)) {
			const list = tasksByVersion.get(task.conversationId as number) ?? [];
			list.push(task);
			tasksByVersion.set(task.conversationId as number, list);
		}
		const items = this.#versions.map(({ id, chat }) => ({ id, chat, status: chatStatus(this.#attached.get(id)?.docs, tasksByVersion.get(id) ?? []) }));
		for (const { id, status } of items) {
			const previous = this.#statuses.get(id);
			this.#statuses.set(id, { status, complete: this.#attached.get(id)?.complete === true });
			// While a chat is still being attached, a question asked long ago looks like a run that just asked it.
			const news = previous && newsOf(previous.status, status);
			if (news && (news !== "approval" || previous.complete)) this.#recordActivity(id, news);
			else if (previous?.status === "running" && status !== "running") this.#recordActivity(id);
		}
		const shown = this.#published.value.items;
		if (items.length === shown.length && items.every((item, index) => shown[index]?.id === item.id && shown[index].chat === item.chat && shown[index].status === item.status)) return;
		this.#published.set({ items }, context);
	}

	#recordActivity(id: number, news?: ChatNews) {
		const at = this.#options.now();
		this.#activityTail = this.#activityTail.then(async () => {
			if (this.#closed) return;
			await this.#options.harness.commit((tx) => touchVersion(tx, id, at, news), BACKGROUND_CONTEXT);
			if (news && !this.#closed) this.#options.onNews(id, news);
		}).catch((error) => {
			if (!this.#closed) this.#options.onError(error);
		});
	}

	#report(end: WatchEnd) {
		if (!this.#closed && end.kind === "failed") this.#options.onError(end.error);
	}
}
