// Native input through Chromium's debugger (the DevTools protocol on one tab): trusted pointer and key events, the
// page's JavaScript dialogs, the XHR and fetch requests an action starts, and screenshots of a tab by id.
import type { Dialog, InputStep, NativeUnavailable } from "../contracts/browser.ts";
import { keyDefinition, type KeyDefinition } from "../lib/keys.ts";
import { KeyedSerial } from "../lib/serial.ts";
import { type Debuggee, ext } from "../platform/webext.ts";
import { type Listed, RequestLog } from "./requests.ts";

type DebuggerApi = NonNullable<typeof ext.debugger>;

const PROTOCOL = "1.3";
/** A safety net: without active work the Engine releases every tab at once; a lost release still lets go after this. */
const IDLE_MS = 5 * 60_000;
/** The debugging bar the extension's first session opens resizes every page; measure after that layout lands. */
const ATTACH_SETTLE_MS = 150;
const COMMAND_TIMEOUT_MS = 10_000;
const CAPTURE_TIMEOUT_MS = 5_000;
/** Survives worker restarts but not the browser's: the user's "Cancel" on the bar holds for this browser session. */
const DECLINED_KEY = "oshawott-native-declined";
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

function keyEvent(type: string, definition: KeyDefinition, modifiers: number, text?: string, commands?: readonly string[]) {
	return {
		type, modifiers, key: definition.key, code: definition.code,
		windowsVirtualKeyCode: definition.keyCode, nativeVirtualKeyCode: definition.keyCode,
		location: definition.location ?? 0,
		...(text === undefined ? {} : { text, unmodifiedText: text }),
		...(commands?.length ? { commands } : {}),
	};
}

/**
 * Modifiers down, the key down and up, modifiers up in reverse. Control or Meta make it a shortcut, which types
 * nothing; so do `editing` commands, which the key runs instead.
 */
function keyCommands(name: string, modifiers: readonly string[] = [], editing?: readonly string[]): [string, object][] {
	const definition = keyDefinition(name);
	const commands: [string, object][] = [];
	let held = 0;
	for (const modifier of modifiers) {
		held |= MODIFIER_BITS[modifier] ?? 0;
		commands.push(["Input.dispatchKeyEvent", keyEvent("rawKeyDown", keyDefinition(modifier), held)]);
	}
	const shortcut = (held & (MODIFIER_BITS.Control! | MODIFIER_BITS.Meta!)) !== 0 || Boolean(editing?.length);
	const shifted = (held & MODIFIER_BITS.Shift!) !== 0 && definition.text !== undefined && /^[a-z]$/.test(definition.text);
	const text = shortcut ? undefined : shifted ? definition.text!.toUpperCase() : definition.text;
	const pressed = shifted ? { ...definition, key: definition.key.toUpperCase() } : definition;
	commands.push(["Input.dispatchKeyEvent", keyEvent(text === undefined ? "rawKeyDown" : "keyDown", pressed, held, text, editing)]);
	commands.push(["Input.dispatchKeyEvent", keyEvent("keyUp", pressed, held)]);
	for (const modifier of [...modifiers].reverse()) {
		held &= ~(MODIFIER_BITS[modifier] ?? 0);
		commands.push(["Input.dispatchKeyEvent", keyEvent("keyUp", keyDefinition(modifier), held)]);
	}
	return commands;
}

// ── Tabs ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the debugger knows of one attached tab: its requests, and a dialog, alerts and pointer state besides. */
class TabState extends RequestLog {
	dialog: Dialog | undefined;
	alerts: string[] = [];
	fileChooser = false;
	buttons = 0;
	button: Button | "none" = "none";
	at = { x: 0, y: 0 };
}

export interface Observed extends Listed {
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
	async native(tabId: number): Promise<{ reason?: NativeUnavailable }> {
		if (!this.#api) return { reason: "unsupported" };
		if (await this.#isDeclined()) return { reason: "declined" };
		try {
			await this.#attach(tabId);
			this.#touch();
			return {};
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

	/** The cursor of an attached tab's requests: what a later `observe` lists requests after. */
	cursor(tabId: number): number | undefined {
		return this.#tabs.get(tabId)?.seq;
	}

	/**
	 * What the tab did since `cursor`: the XHR and fetch requests started since then, once settled — a dialog cuts
	 * that short, as the frozen page finishes nothing — with alerts shown and a dialog left open.
	 */
	async observe(tabId: number, cursor: number, quietSince?: number): Promise<Observed> {
		const state = this.#tabs.get(tabId);
		if (!state) return {};
		const listed = await state.settle(cursor, () => state.dialog !== undefined || this.#tabs.get(tabId) !== state, quietSince);
		const alerts = state.alerts.splice(0);
		const fileChooser = state.fileChooser;
		state.fileChooser = false;
		return {
			...listed,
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
		const barShown = this.#tabs.size > 0;
		const state = new TabState();
		this.#tabs.set(tabId, state);
		try {
			// One session runs its commands in order: send them together.
			await Promise.all([
				this.#send(tabId, "Page.enable"),
				// Receipts read a request's method, URL and status only. By default the browser would also keep every
				// response body for this session and send each POST body along with its request.
				this.#send(tabId, "Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 1 }),
				// A file chooser a trusted click opens would be a native window nothing here can close: report it instead.
				this.#send(tabId, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => undefined),
			]);
		} catch (error) {
			this.#drop(tabId);
			await api.detach(target).catch(() => undefined);
			throw error;
		}
		if (!barShown) await sleep(ATTACH_SETTLE_MS);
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
				return keyCommands(step.key ?? "", step.modifiers, step.commands);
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
				// Each redirect hop repeats the request's id and type: it keeps the request's place.
				const { requestId, request, type } = params as { requestId: string; request: { url: string; method: string }; type?: string };
				if (type && TRACKED.has(type)) state.started(requestId, request.method, request.url);
				return;
			}
			case "Network.responseReceived": {
				const { requestId, response } = params as { requestId: string; response: { status: number } };
				state.responded(requestId, response.status);
				return;
			}
			case "Network.loadingFinished":
				state.finished((params as { requestId: string }).requestId);
				return;
			case "Network.loadingFailed": {
				const { requestId, errorText, canceled, blockedReason } = params as { requestId: string; errorText?: string; canceled?: boolean; blockedReason?: string };
				state.finished(requestId, canceled ? "canceled" : blockedReason ? `blocked (${blockedReason})` : errorText || "failed");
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
