// Native input through Chromium's debugger (the DevTools protocol on one tab): trusted pointer and key events, the
// page's JavaScript dialogs, the XHR and fetch requests an action starts, and screenshots of a tab by id.
import type { Dialog, InputStep, NativeUnavailable, Request } from "../contracts/browser.ts";
import { keyDefinition, type KeyDefinition } from "../lib/keys.ts";
import { KeyedSerial } from "../lib/serial.ts";
import { type Debuggee, ext } from "../platform/webext.ts";

type DebuggerApi = NonNullable<typeof ext.debugger>;

const PROTOCOL = "1.3";
/** A safety net: without active work the Engine releases every tab at once; a lost release still lets go after this. */
const IDLE_MS = 5 * 60_000;
/** The bar a first attach opens resizes the page; measure after that layout lands. */
const ATTACH_SETTLE_MS = 150;
const COMMAND_TIMEOUT_MS = 10_000;
const CAPTURE_TIMEOUT_MS = 5_000;
/** Survives worker restarts but not the browser's: the user's "Cancel" on the bar holds for this browser session. */
const DECLINED_KEY = "oshawott-native-declined";
const KEEP_REQUESTS = 200;
/** After an action: requests it started may finish within this long, and the network counts as idle after this quiet. */
const NETWORK_SETTLE_MS = 3_000;
const NETWORK_QUIET_MS = 150;
const LISTED_REQUESTS = 5;
const MAX_URL = 200;
const MAX_MESSAGE = 500;
const TRACKED = new Set(["XHR", "Fetch"]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise,
		new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
	]).finally(() => clearTimeout(timer));
}

const MODIFIER_BITS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const BUTTON_BITS = { left: 1, right: 2, middle: 4 } as const;
type Button = keyof typeof BUTTON_BITS;

const modifierMask = (modifiers: readonly string[] = []) => modifiers.reduce((mask, name) => mask | (MODIFIER_BITS[name] ?? 0), 0);

function keyEvent(type: string, definition: KeyDefinition, modifiers: number, text?: string) {
	return {
		type, modifiers, key: definition.key, code: definition.code,
		windowsVirtualKeyCode: definition.keyCode, nativeVirtualKeyCode: definition.keyCode,
		location: definition.location ?? 0,
		...(text === undefined ? {} : { text, unmodifiedText: text }),
	};
}

/** Modifiers down, the key down and up, modifiers up in reverse. Control or Meta make it a shortcut, which types nothing. */
function keyCommands(name: string, modifiers: readonly string[] = []): [string, object][] {
	const definition = keyDefinition(name);
	const commands: [string, object][] = [];
	let held = 0;
	for (const modifier of modifiers) {
		held |= MODIFIER_BITS[modifier] ?? 0;
		commands.push(["Input.dispatchKeyEvent", keyEvent("rawKeyDown", keyDefinition(modifier), held)]);
	}
	const shortcut = (held & (MODIFIER_BITS.Control! | MODIFIER_BITS.Meta!)) !== 0;
	const shifted = (held & MODIFIER_BITS.Shift!) !== 0 && definition.text !== undefined && /^[a-z]$/.test(definition.text);
	const text = shortcut ? undefined : shifted ? definition.text!.toUpperCase() : definition.text;
	const pressed = shifted ? { ...definition, key: definition.key.toUpperCase() } : definition;
	commands.push(["Input.dispatchKeyEvent", keyEvent(text === undefined ? "rawKeyDown" : "keyDown", pressed, held, text)]);
	commands.push(["Input.dispatchKeyEvent", keyEvent("keyUp", pressed, held)]);
	for (const modifier of [...modifiers].reverse()) {
		held &= ~(MODIFIER_BITS[modifier] ?? 0);
		commands.push(["Input.dispatchKeyEvent", keyEvent("keyUp", keyDefinition(modifier), held)]);
	}
	return commands;
}

// ── Tabs ────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Tracked { seq: number; method: string; url: string; status?: number; error?: string; done: boolean }

/** What the debugger knows of one attached tab. */
class TabState {
	dialog: Dialog | undefined;
	alerts: string[] = [];
	fileChooser = false;
	readonly requests = new Map<string, Tracked>();
	seq = 0;
	buttons = 0;
	button: Button | "none" = "none";
	at = { x: 0, y: 0 };
	readonly #waiters = new Set<() => void>();

	notify() {
		for (const waiter of [...this.#waiters]) waiter();
	}

	/** Resolves once `done()` holds — checked now and at each notify — or after `ms`, or when `signal` aborts. */
	until(done: () => boolean, ms: number, signal?: AbortSignal): Promise<void> {
		if (done() || signal?.aborted) return Promise.resolve();
		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				this.#waiters.delete(check);
				signal?.removeEventListener("abort", finish);
				resolve();
			};
			const check = () => { if (done()) finish(); };
			const timer = setTimeout(finish, ms);
			this.#waiters.add(check);
			signal?.addEventListener("abort", finish, { once: true });
		});
	}

	pendingSince(cursor: number) {
		for (const request of this.requests.values()) if (request.seq > cursor && !request.done) return true;
		return false;
	}

	trim() {
		if (this.requests.size <= KEEP_REQUESTS) return;
		for (const [id, request] of this.requests) {
			if (this.requests.size <= KEEP_REQUESTS) break;
			if (request.done) this.requests.delete(id);
		}
	}
}

export interface Observed {
	requests?: Request[];
	requestsMore?: boolean;
	alerts?: string[];
	dialog?: Dialog;
	fileChooser?: boolean;
}

export class Debuggers {
	readonly #api: DebuggerApi | undefined;
	readonly #tabs = new Map<number, TabState>();
	readonly #attaching = new Map<number, Promise<TabState>>();
	readonly #inputs = new KeyedSerial<number>();
	#declined: boolean | undefined;
	#idle: ReturnType<typeof setTimeout> | undefined;

	constructor(api: DebuggerApi | undefined = ext.debugger) {
		this.#api = api;
		api?.onEvent.addListener((source, method, params) => this.#event(source, method, params));
		api?.onDetach.addListener((source, reason) => this.#detached(source, reason));
	}

	get supported() {
		return this.#api !== undefined;
	}

	attached(tabId: number) {
		return this.#tabs.has(tabId);
	}

	openDialog(tabId: number): Dialog | undefined {
		return this.#tabs.get(tabId)?.dialog;
	}

	/** Attaches to the tab, or gives the reason native input cannot drive it. */
	async native(tabId: number): Promise<{ cursor?: number; reason?: NativeUnavailable }> {
		if (!this.#api) return { reason: "unsupported" };
		if (await this.#isDeclined()) return { reason: "declined" };
		try {
			const state = await this.#attach(tabId);
			this.#touch();
			return { cursor: state.seq };
		} catch (error) {
			console.debug("[oshawott broker] debugger", tabId, error);
			return { reason: /already attached|another debugger/i.test(messageOf(error)) ? "busy" : "failed" };
		}
	}

	async input(tabId: number, steps: readonly InputStep[]): Promise<{ dialog?: Dialog }> {
		return this.#inputs.run(tabId, async () => {
			const state = this.#require(tabId);
			this.#touch();
			// A dialog that opened on a press dropped its release: let go first, or the next move would drag.
			const held = (Object.keys(BUTTON_BITS) as Button[]).filter((button) => state.buttons & BUTTON_BITS[button]);
			for (const step of [...held.map((button): InputStep => ({ kind: "up", ...state.at, button })), ...steps]) {
				if (state.dialog) return { dialog: state.dialog };
				if (step.kind === "pause") {
					await sleep(step.ms ?? 50);
					continue;
				}
				for (const [method, params] of this.#commands(state, step)) {
					// A command that opens a dialog does not return until the dialog closes: report the dialog instead.
					// The rest of the steps are dropped, so nothing the model did not see is sent after it is answered.
					const opened = new AbortController();
					const sent = this.#send(tabId, method, params);
					sent.catch(() => {});
					try {
						await Promise.race([sent, state.until(() => state.dialog !== undefined, COMMAND_TIMEOUT_MS, opened.signal)]);
					} finally {
						opened.abort();
					}
					if (state.dialog) return { dialog: state.dialog };
					await sent;
				}
			}
			return {};
		});
	}

	async dialog(tabId: number, waitMs = 0, signal?: AbortSignal): Promise<Dialog | null> {
		const state = this.#tabs.get(tabId);
		if (!state) return null;
		if (waitMs > 0) await state.until(() => state.dialog !== undefined || !this.#tabs.has(tabId), waitMs, signal);
		return state.dialog ?? null;
	}

	async answerDialog(tabId: number, accept: boolean, text?: string): Promise<void> {
		const state = this.#tabs.get(tabId);
		if (!state?.dialog) throw new Error("No dialog is open on this tab.");
		await this.#send(tabId, "Page.handleJavaScriptDialog", { accept, ...(text === undefined ? {} : { promptText: text }) });
		state.dialog = undefined;
		state.notify();
	}

	/**
	 * What the tab did since `cursor`: waits until the XHR and fetch requests started since then are done — and the
	 * network stayed quiet a moment — at most a few seconds, then lists them with alerts shown and a dialog left open.
	 */
	async observe(tabId: number, cursor: number): Promise<Observed> {
		const state = this.#tabs.get(tabId);
		if (!state) return {};
		const deadline = Date.now() + NETWORK_SETTLE_MS;
		while (Date.now() < deadline && !state.dialog && this.#tabs.get(tabId) === state) {
			if (state.pendingSince(cursor)) {
				await state.until(() => !state.pendingSince(cursor) || state.dialog !== undefined, deadline - Date.now());
				continue;
			}
			const seen = state.seq;
			await state.until(() => state.seq !== seen || state.dialog !== undefined, Math.min(NETWORK_QUIET_MS, deadline - Date.now()));
			if (state.seq === seen) break;
		}
		const since = [...state.requests.values()].filter((request) => request.seq > cursor);
		const requests = since.slice(0, LISTED_REQUESTS).map(({ method, url, status, error, done }): Request => ({
			method, url: clip(url, MAX_URL),
			...(status === undefined ? {} : { status }),
			...(error === undefined ? {} : { error }),
			...(done ? {} : { pending: true }),
		}));
		const alerts = state.alerts.splice(0);
		const fileChooser = state.fileChooser;
		state.fileChooser = false;
		return {
			...(requests.length ? { requests } : {}),
			...(since.length > LISTED_REQUESTS ? { requestsMore: true } : {}),
			...(alerts.length ? { alerts } : {}),
			...(state.dialog ? { dialog: state.dialog } : {}),
			...(fileChooser ? { fileChooser } : {}),
		};
	}

	/** The tab's viewport as a JPEG data URL; a background tab whose page has no picture to give times out. */
	async capture(tabId: number): Promise<string> {
		this.#require(tabId);
		this.#touch();
		const { data } = await this.#send(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 85 }, CAPTURE_TIMEOUT_MS) as { data: string };
		return `data:image/jpeg;base64,${data}`;
	}

	/** Detaches from every tab; `forget` also forgets that the user stopped native input. */
	async release({ forget = false }: { forget?: boolean } = {}): Promise<void> {
		clearTimeout(this.#idle);
		this.#idle = undefined;
		const tabs = [...this.#tabs.keys()];
		for (const tabId of tabs) this.#drop(tabId);
		await Promise.all(tabs.map((tabId) => this.#api?.detach({ tabId }).catch(() => undefined)));
		if (forget && this.#declined !== false) {
			this.#declined = false;
			await ext.storage?.session.set({ [DECLINED_KEY]: false }).catch(() => undefined);
		}
	}

	#require(tabId: number): TabState {
		const state = this.#tabs.get(tabId);
		if (!state) throw new Error("Native input is not attached to this tab.");
		return state;
	}

	#touch() {
		clearTimeout(this.#idle);
		this.#idle = setTimeout(() => void this.release(), IDLE_MS);
	}

	async #isDeclined(): Promise<boolean> {
		if (this.#declined === undefined) {
			const stored = await ext.storage?.session.get(DECLINED_KEY).catch(() => undefined);
			this.#declined = stored?.[DECLINED_KEY] === true;
		}
		return this.#declined;
	}

	#attach(tabId: number): Promise<TabState> {
		const ready = this.#tabs.get(tabId);
		if (ready) return Promise.resolve(ready);
		let pending = this.#attaching.get(tabId);
		if (!pending) {
			pending = this.#connect(tabId).finally(() => this.#attaching.delete(tabId));
			this.#attaching.set(tabId, pending);
		}
		return pending;
	}

	async #connect(tabId: number): Promise<TabState> {
		const api = this.#api!;
		const target = { tabId };
		try {
			await api.attach(target, PROTOCOL);
		} catch (error) {
			// A worker that restarted while attached forgot its session, which the browser still holds for this
			// extension: detaching works only then. Anyone else's session (DevTools) keeps the original error.
			if (!/already attached/i.test(messageOf(error))) throw error;
			await api.detach(target).catch(() => { throw error; });
			await api.attach(target, PROTOCOL);
		}
		const state = new TabState();
		this.#tabs.set(tabId, state);
		try {
			await this.#send(tabId, "Page.enable");
			await this.#send(tabId, "Network.enable");
			// A file chooser a trusted click opens would be a native window nothing here can close: report it instead.
			await this.#send(tabId, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => undefined);
		} catch (error) {
			this.#drop(tabId);
			await api.detach(target).catch(() => undefined);
			throw error;
		}
		await sleep(ATTACH_SETTLE_MS);
		return state;
	}

	#send(tabId: number, method: string, params?: object, ms = COMMAND_TIMEOUT_MS): Promise<unknown> {
		return withTimeout(this.#api!.sendCommand({ tabId }, method, params), ms, `The page did not answer ${method} within ${ms / 1000} s.`);
	}

	#commands(state: TabState, step: InputStep): [string, object][] {
		const modifiers = modifierMask(step.modifiers);
		const point = { x: step.x ?? state.at.x, y: step.y ?? state.at.y };
		if (step.kind !== "key" && step.kind !== "text") state.at = point;
		const button: Button = step.button ?? "left";
		switch (step.kind) {
			case "move":
				return [["Input.dispatchMouseEvent", { type: "mouseMoved", ...point, button: state.button, buttons: state.buttons, modifiers }]];
			case "down":
				state.buttons |= BUTTON_BITS[button];
				state.button = button;
				return [["Input.dispatchMouseEvent", { type: "mousePressed", ...point, button, buttons: state.buttons, clickCount: step.clickCount ?? 1, modifiers }]];
			case "up":
				state.buttons &= ~BUTTON_BITS[button];
				state.button = state.buttons === 0 ? "none" : state.button;
				return [["Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button, buttons: state.buttons, clickCount: step.clickCount ?? 1, modifiers }]];
			case "wheel":
				return [["Input.dispatchMouseEvent", { type: "mouseWheel", ...point, button: "none", deltaX: step.deltaX ?? 0, deltaY: step.deltaY ?? 0, modifiers }]];
			case "key":
				return keyCommands(step.key ?? "", step.modifiers);
			case "text":
				return [["Input.insertText", { text: step.text ?? "" }]];
			default:
				return [];
		}
	}

	#event({ tabId }: Debuggee, method: string, params: unknown) {
		const state = tabId === undefined ? undefined : this.#tabs.get(tabId);
		if (!state || tabId === undefined) return;
		switch (method) {
			case "Page.javascriptDialogOpening": {
				const { type, message, defaultPrompt } = params as { type: Dialog["type"]; message: string; defaultPrompt?: string };
				if (type === "alert") {
					// An alert asks nothing: accept it at once, and report what it said.
					state.alerts.push(clip(message, MAX_MESSAGE));
					void this.#send(tabId, "Page.handleJavaScriptDialog", { accept: true }).catch(() => undefined);
					return;
				}
				state.dialog = { type, message: clip(message, MAX_MESSAGE), ...(type === "prompt" && defaultPrompt ? { defaultPrompt: clip(defaultPrompt, MAX_MESSAGE) } : {}) };
				state.notify();
				return;
			}
			case "Page.javascriptDialogClosed":
				state.dialog = undefined;
				state.notify();
				return;
			case "Page.fileChooserOpened":
				state.fileChooser = true;
				return;
			case "Network.requestWillBeSent": {
				const { requestId, request, type, redirectResponse } = params as {
					requestId: string; request: { url: string; method: string }; type?: string; redirectResponse?: unknown;
				};
				const known = state.requests.get(requestId);
				if (known && redirectResponse) {
					known.url = request.url;
					return;
				}
				if (!type || !TRACKED.has(type)) return;
				state.requests.set(requestId, { seq: ++state.seq, method: request.method, url: request.url, done: false });
				state.trim();
				state.notify();
				return;
			}
			case "Network.responseReceived": {
				const { requestId, response } = params as { requestId: string; response: { status: number } };
				const known = state.requests.get(requestId);
				if (known) known.status = response.status;
				return;
			}
			case "Network.loadingFinished":
			case "Network.loadingFailed": {
				const { requestId, errorText, canceled, blockedReason } = params as { requestId: string; errorText?: string; canceled?: boolean; blockedReason?: string };
				const known = state.requests.get(requestId);
				if (!known) return;
				known.done = true;
				if (method === "Network.loadingFailed") known.error = canceled ? "canceled" : blockedReason ? `blocked (${blockedReason})` : errorText || "failed";
				state.notify();
				return;
			}
		}
	}

	#detached({ tabId }: Debuggee, reason: string) {
		if (tabId !== undefined) this.#drop(tabId);
		if (reason === "canceled_by_user") {
			this.#declined = true;
			void ext.storage?.session.set({ [DECLINED_KEY]: true }).catch(() => undefined);
			void this.release();
		}
	}

	#drop(tabId: number) {
		const state = this.#tabs.get(tabId);
		this.#tabs.delete(tabId);
		if (state) {
			state.dialog = undefined;
			state.notify();
		}
		if (this.#tabs.size === 0) {
			clearTimeout(this.#idle);
			this.#idle = undefined;
		}
	}
}
