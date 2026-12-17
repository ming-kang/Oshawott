import { computed, shallowRef, type ComputedRef, type ShallowRef } from "vue";
import type { AgentState, InboxItem, InboxState, LiveState } from "@earendil-works/pi-durable";
import type { Watchable } from "@earendil-works/chord/watch";
import { ConversationTranscript, type TranscriptItem as DurableTranscriptItem, type TranscriptView } from "@earendil-works/pi-durable";
import { DEFAULT_BUSY_MODE, PREFERENCE_DEFAULTS, type ApprovalView, type BusyMode, type ChatConfiguration, type ChatSummary, type LoginView, type ModelRef, type Preferences, type ProviderSummary, type ThinkingLevel } from "../contracts/chat.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import type { ChatSession, WorkspaceRef } from "./session.ts";
import { availableModel, clampThinking, configuredProviders, sameModel, shownModel, supportedThinkingLevels } from "./models.ts";
import { watchMember } from "./watch-member.ts";

export type QueueItem = Extract<InboxItem, { mode: BusyMode }>;

/**
 * The panel's only read model. Chord members remain owned by ChatSession; computed selectors
 * republish only the value a component uses, so a streaming token does not redraw settings.
 */
export class PanelStore {
	readonly #session: ChatSession;
	readonly #transcript = shallowRef<TranscriptView | null>(null);
	readonly defaultModel = shallowRef<WorkspaceRef["defaultModel"]["value"]>(null);
	readonly #defaultThinking = shallowRef<WorkspaceRef["defaultThinkingLevel"]["value"]>("off");
	readonly #agent: ComputedRef<AgentState | undefined>;
	#history: ConversationTranscript | undefined;
	readonly reconnecting = shallowRef(false);
	readonly sending = shallowRef(false);
	readonly forking = shallowRef(false);
	readonly conversationKey = shallowRef(0);

	readonly chats = shallowRef<readonly ChatSummary[]>([]);
	readonly providers = shallowRef<readonly ProviderSummary[]>([]);
	readonly connected = computed(() => configuredProviders(this.providers.value));
	readonly needsSetup = computed(() => this.loaded.value && !this.reconnecting.value && this.status.value === "new" && !this.connected.value.length);
	readonly hasModels = computed(() => this.connected.value.some((provider) => provider.models.length > 0));
	readonly logins = shallowRef<readonly LoginView[]>([]);
	readonly id: ComputedRef<number | undefined>;
	readonly status: ComputedRef<ChatSession["status"]>;
	readonly loaded: ComputedRef<boolean>;
	readonly model: ComputedRef<ModelRef | undefined>;
	readonly thinking: ComputedRef<ThinkingLevel>;
	readonly configuration: ComputedRef<ChatConfiguration | undefined>;
	readonly thinkingFor: (model: ModelRef | undefined) => ThinkingLevel;
	readonly busyMode = shallowRef<BusyMode>(DEFAULT_BUSY_MODE);
	readonly configuring: ComputedRef<boolean>;
	readonly ready: ComputedRef<boolean>;
	readonly title: ComputedRef<string>;
	readonly live: ComputedRef<LiveState | undefined>;
	readonly busy: ComputedRef<boolean>;
	readonly queue: ComputedRef<readonly QueueItem[]>;
	readonly approvals: ComputedRef<readonly ApprovalView[]>;
	readonly target: ComputedRef<number | null>;
	readonly preferences = shallowRef<Preferences>(PREFERENCE_DEFAULTS);
	readonly instructions = shallowRef("");
	readonly transcript: ShallowRef<TranscriptView | null> = this.#transcript;

	constructor(session: ChatSession) {
		this.#session = session;
		this.id = computed(() => session.id);
		this.status = computed(() => session.status);
		this.loaded = computed(() => session.loaded);
		this.#agent = computed(() => this.transcript.value?.docs["pi.agent"] as AgentState | undefined);
		this.model = computed((previous) => {
			if (!this.loaded.value) return undefined;
			const next = this.id.value === undefined
				? shownModel(this.providers.value, this.defaultModel.value ?? undefined)
				: this.#agent.value?.model;
			return sameModel(previous, next) ? previous : next;
		});
		const requested = computed<ThinkingLevel>(() =>
			this.id.value === undefined ? this.#defaultThinking.value : this.#agent.value?.thinkingLevel ?? "off");
		this.thinkingFor = (model) => clampThinking(supportedThinkingLevels(this.providers.value, model), requested.value);
		this.thinking = computed(() => this.thinkingFor(this.model.value));
		this.configuration = computed(() => {
			const model = this.model.value;
			return model && availableModel(this.providers.value, model) ? { model, thinkingLevel: this.thinking.value } : undefined;
		});
		this.configuring = computed(() => session.configuring !== undefined);
		this.ready = computed(() => !this.reconnecting.value && this.configuration.value !== undefined);
		this.title = computed(() => this.chats.value.find((chat) => chat.id === this.id.value)?.title ?? "");
		this.live = computed(() => this.transcript.value?.docs["pi.live"] as LiveState | undefined);
		this.busy = computed(() => Boolean(this.live.value?.run));
		const inbox = computed(() => this.transcript.value?.docs["pi.inbox"] as InboxState | undefined);
		this.queue = computed(() => (inbox.value?.items ?? []).filter((item): item is QueueItem => item.mode === "steer" || item.mode === "followUp"));
		this.approvals = computed(() => session.approvals.value);
		this.target = computed(() => session.target.value);
	}

	/** Whether the visible chat already runs with `configuration`. */
	matchesChat(configuration: ChatConfiguration) {
		return sameModel(this.#agent.value?.model, configuration.model) && (this.#agent.value?.thinkingLevel ?? "off") === configuration.thinkingLevel;
	}

	/** Whether the Workspace default already equals `configuration`. */
	matchesDefault(configuration: ChatConfiguration) {
		return sameModel(this.defaultModel.value ?? undefined, configuration.model) && this.#defaultThinking.value === configuration.thinkingLevel;
	}

	async attachWorkspace(workspace: WorkspaceRef, chatsChanged: (previous: readonly ChatSummary[], next: readonly ChatSummary[]) => Promise<void>) {
		const bind = async <T,>(member: Watchable<T>, target: ShallowRef<T>) =>
			watchMember(await member.watch(BACKGROUND_CONTEXT), (value) => { target.value = value; });
		const chats = await workspace.chats.watch(BACKGROUND_CONTEXT);
		this.chats.value = chats.value;
		watchMember(chats, (next) => {
			const previous = this.chats.value;
			this.chats.value = next;
			if (previous !== next) return chatsChanged(previous, next);
		});
		await Promise.all([
			bind(workspace.providers, this.providers),
			bind(workspace.logins, this.logins),
			bind(workspace.defaultModel, this.defaultModel),
			bind(workspace.defaultThinkingLevel, this.#defaultThinking),
			bind(workspace.busyMode, this.busyMode),
			bind(workspace.instructions, this.instructions),
			bind(workspace.preferences, this.preferences),
		]);
	}

	/** A chat switch drops all client-side transcript pages along with its remote reference. */
	beginConversation(id: number | undefined) {
		this.conversationKey.value++;
		this.#history = id === undefined ? undefined : new ConversationTranscript(async (query, limit, context) => {
			const chat = this.#session.chat;
			if (!chat || this.#session.id !== id) throw new Error("The chat is not open.");
			return chat.entries({ query, limit }, context);
		});
		this.#transcript.value = null;
	}

	/** Merge one watched window synchronously; committed entries are immutable and are retained by the transcript. */
	publishView() {
		const view = this.#session.view;
		this.#transcript.value = view && this.#history ? { ...this.#history.merge(view) } : null;
	}

	async loadEarlier() {
		const history = this.#history;
		if (!history) return;
		const next = await history.loadEarlier(BACKGROUND_CONTEXT);
		if (history === this.#history) this.#transcript.value = next;
	}

	async fillGap(gap: Extract<DurableTranscriptItem, { kind: "gap" }>) {
		const history = this.#history;
		if (!history) return;
		const next = await history.fillGap(gap, BACKGROUND_CONTEXT);
		if (history === this.#history) this.#transcript.value = next;
	}
}
