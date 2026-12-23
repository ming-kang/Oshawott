import { computed, shallowRef, type ComputedRef, type ShallowRef } from "vue";
import type { AgentState, InboxItem, InboxState, LiveState } from "@earendil-works/pi-durable";
import type { Watchable } from "@earendil-works/chord/watch";
import { ConversationTranscript, type TranscriptItem as DurableTranscriptItem, type TranscriptView } from "@earendil-works/pi-durable";
import type { ApprovalView, ChatSummary } from "../contracts/chat.ts";
import type { ChatConfiguration, LoginView, ModelRef, ProviderSummary, ThinkingLevel } from "../contracts/providers.ts";
import { DEFAULT_BUSY_MODE, PREFERENCE_DEFAULTS, type BusyMode, type Preferences } from "../contracts/settings.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import type { ChatSession, EngineRefs } from "./session.ts";
import { availableModel, clampThinking, configuredProviders, newChatModel, sameModel, supportedThinkingLevels } from "./models.ts";
import { watchMember } from "./watch-member.ts";

export type QueueItem = Extract<InboxItem, { mode: BusyMode }>;

export class PanelStore {
	readonly #session: ChatSession;
	readonly #transcript = shallowRef<TranscriptView | null>(null);
	readonly defaultModel = shallowRef<ModelRef | null>(null);
	readonly #defaultThinking = shallowRef<ThinkingLevel>("off");
	readonly #agent: ComputedRef<AgentState | undefined>;
	#history: ConversationTranscript | undefined;
	readonly reconnecting = shallowRef(false);
	readonly sending = shallowRef(false);
	readonly forking = shallowRef(false);
	readonly conversationKey = shallowRef(0);

	readonly chats = shallowRef<readonly ChatSummary[]>([]);
	readonly providers = shallowRef<readonly ProviderSummary[]>([]);
	readonly connected = computed(() => configuredProviders(this.providers.value));
	readonly needsSetup = computed(() => this.#session.loaded && !this.reconnecting.value && this.#session.status === "new" && !this.connected.value.length);
	readonly hasModels = computed(() => this.connected.value.some((provider) => provider.models.length > 0));
	readonly logins = shallowRef<readonly LoginView[]>([]);
	readonly model: ComputedRef<ModelRef | undefined>;
	readonly thinking: ComputedRef<ThinkingLevel>;
	readonly configuration: ComputedRef<ChatConfiguration | undefined>;
	readonly thinkingFor: (model: ModelRef | undefined) => ThinkingLevel;
	readonly busyMode = shallowRef<BusyMode>(DEFAULT_BUSY_MODE);
	readonly ready: ComputedRef<boolean>;
	/** The chat whose version is open. */
	readonly chat: ComputedRef<ChatSummary | undefined>;
	readonly live: ComputedRef<LiveState | undefined>;
	readonly busy: ComputedRef<boolean>;
	readonly queue: ComputedRef<readonly QueueItem[]>;
	readonly preferences = shallowRef<Preferences>(PREFERENCE_DEFAULTS);
	readonly instructions = shallowRef("");
	readonly toolErrors = shallowRef(0);
	readonly transcript: ShallowRef<TranscriptView | null> = this.#transcript;

	constructor(session: ChatSession) {
		this.#session = session;
		this.#agent = computed(() => this.transcript.value?.docs["pi.agent"] as AgentState | undefined);
		this.model = computed((previous) => {
			if (!session.loaded) return undefined;
			const next = session.id === undefined
				? newChatModel(this.providers.value, this.defaultModel.value ?? undefined)
				: this.#agent.value?.model;
			return sameModel(previous, next) ? previous : next;
		});
		const requested = computed<ThinkingLevel>(() =>
			session.id === undefined ? this.#defaultThinking.value : this.#agent.value?.thinkingLevel ?? "off");
		this.thinkingFor = (model) => clampThinking(supportedThinkingLevels(this.providers.value, model), requested.value);
		this.thinking = computed(() => this.thinkingFor(this.model.value));
		this.configuration = computed(() => {
			const model = this.model.value;
			return model && availableModel(this.providers.value, model) ? { model, thinkingLevel: this.thinking.value } : undefined;
		});
		this.ready = computed(() => !this.reconnecting.value && this.configuration.value !== undefined);
		this.chat = computed(() => this.chats.value.find((chat) => chat.versions.some((version) => version.id === session.id)));
		this.live = computed(() => this.transcript.value?.docs["pi.live"] as LiveState | undefined);
		this.busy = computed(() => Boolean(this.live.value?.run));
		const inbox = computed(() => this.transcript.value?.docs["pi.inbox"] as InboxState | undefined);
		this.queue = computed(() => (inbox.value?.items ?? []).filter((item): item is QueueItem => item.mode === "steer" || item.mode === "followUp"));
	}

	async attach(engine: EngineRefs, chatsChanged: (previous: readonly ChatSummary[], next: readonly ChatSummary[]) => Promise<void>) {
		const bind = async <T,>(member: Watchable<T>, target: ShallowRef<T>) =>
			watchMember(await member.watch(BACKGROUND_CONTEXT), (value) => { target.value = value; });
		const chats = await engine.chats.chats.watch(BACKGROUND_CONTEXT);
		this.chats.value = chats.value;
		watchMember(chats, (next) => {
			const previous = this.chats.value;
			this.chats.value = next;
			if (previous !== next) return chatsChanged(previous, next);
		});
		await Promise.all([
			bind(engine.providers.providers, this.providers),
			bind(engine.providers.logins, this.logins),
			bind(engine.settings.defaultModel, this.defaultModel),
			bind(engine.settings.defaultThinkingLevel, this.#defaultThinking),
			bind(engine.settings.busyMode, this.busyMode),
			bind(engine.settings.instructions, this.instructions),
			bind(engine.settings.preferences, this.preferences),
			bind(engine.settings.toolErrors, this.toolErrors),
		]);
	}

	beginConversation(id: number | undefined) {
		this.conversationKey.value++;
		this.#history = id === undefined ? undefined : new ConversationTranscript(async (query, limit, context) => {
			const chat = this.#session.chat;
			if (!chat || this.#session.id !== id) throw new Error("The chat is not open.");
			return chat.entries({ query, limit }, context);
		});
		this.#transcript.value = null;
	}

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
