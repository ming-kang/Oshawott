import { computed, createApp, h, nextTick, shallowRef, type App } from "vue";
import { ConversationTranscript, type ConversationView, type InboxState, type LiveState, type TranscriptView } from "@earendil-works/pi-durable";
import type { PanelController } from "../controller.ts";
import type { PanelStore } from "../store.ts";
import { Overlays } from "../overlay.ts";
import { MessageQueue } from "../queue.tsx";
import { Transcript } from "../transcript.tsx";
import { h as dom } from "../ui.ts";

/** Fake stores set only what a component reads; their keys must still exist on the real store. */
type StoreFake = Partial<Record<keyof PanelStore, unknown>>;

type TranscriptFixtureActions = {
	suggest(text: string): void; openSettings(): void; chooseModel(): void;
	retry(): Promise<unknown>; readFile(path: string): Promise<Uint8Array>;
};
type TranscriptFixtureState = { kind: "loading" } | { kind: "empty"; ready: boolean } | { kind: "conversation"; view: ConversationView; ready: boolean };

/** Mounts the real Vue transcript against local state; no production adapter or second renderer. */
export class TranscriptFixture {
	readonly element = dom("div");
	readonly controller: PanelController;
	readonly #transcript = shallowRef<TranscriptView | null>(null);
	readonly #status = shallowRef<"new" | "loading" | "open">("open");
	readonly #loaded = shallowRef(true);
	readonly #ready = shallowRef(true);
	readonly #live = computed(() => this.#transcript.value?.docs["pi.live"] as LiveState | undefined);
	readonly #busy = computed(() => Boolean(this.#live.value?.run));
	readonly #app: App;
	#history = new ConversationTranscript(async () => { throw new Error("No history in this fixture."); });

	constructor(actions: TranscriptFixtureActions) {
		const store = {
			transcript: this.#transcript, status: this.#status, loaded: this.#loaded, ready: this.#ready, needsSetup: shallowRef(true),
			live: this.#live, busy: this.#busy, forking: shallowRef(false), chats: shallowRef([]), id: shallowRef(),
			loadEarlier: async () => undefined, fillGap: async () => undefined,
		} satisfies StoreFake;
		this.controller = {
			overlays: new Overlays(), store,
			scroller: shallowRef(),
			session: { opened: { readFile: ({ path }: { path: string }) => actions.readFile(path) } },
			retry: actions.retry,
			openSettings: actions.openSettings, openModelMenu: actions.chooseModel,
			send: (text?: string) => text === undefined ? Promise.resolve() : actions.suggest(text),
		} as unknown as PanelController;
		this.#app = createApp({ render: () => h(Transcript, { controller: this.controller }) });
		this.#app.mount(this.element);
	}

	get busy() { return this.#busy.value; }

	async update(state: TranscriptFixtureState) {
		if (state.kind === "conversation") {
			this.#status.value = "open";
			this.#ready.value = state.ready;
			this.#transcript.value = { ...this.#history.merge(state.view) };
		} else {
			this.#transcript.value = null;
			this.#status.value = state.kind === "empty" ? "new" : "loading";
			if (state.kind === "empty") this.#ready.value = state.ready;
		}
		await nextTick();
		await nextTick();
	}

	dispose() { this.#app.unmount(); }
}

export class QueueFixture {
	readonly element = dom("div");
	readonly #view = shallowRef<ConversationView | null>(null);
	readonly #queue = computed(() => {
		const inbox = this.#view.value?.docs["pi.inbox"] as InboxState | undefined;
		return (inbox?.items ?? []).filter((item) => item.mode === "steer" || item.mode === "followUp");
	});
	readonly #live = computed(() => this.#view.value?.docs["pi.live"] as LiveState | undefined);
	readonly #app: App;

	constructor(overlays: Overlays, actions: {
		update(id: number, change: Record<string, unknown>): Promise<unknown>; cancel(id: number): Promise<unknown>; continue(): Promise<unknown>;
	}) {
		const controller = {
			overlays, retry: actions.continue,
			store: { id: shallowRef(1), forking: shallowRef(false), ready: shallowRef(true), queue: this.#queue, live: this.#live, transcript: this.#view } satisfies StoreFake,
			session: { opened: {
				updateQueued: ({ id, ...change }: { id: number }) => actions.update(id, change),
				cancelQueued: ({ id }: { id: number }) => actions.cancel(id),
			} },
		} as unknown as PanelController;
		this.#app = createApp({ render: () => h(MessageQueue, { controller }) });
		this.#app.mount(this.element);
	}

	get count() { return this.#queue.value.length; }
	get hidden(): boolean { return this.element.querySelector<HTMLElement>("#queue")?.hidden === true; }
	async update(view: ConversationView | null) { this.#view.value = view; await nextTick(); }
	dispose() { this.#app.unmount(); }
}
