import type { Dialog, InputStep, Modifiers, MouseButton, NativeUnavailable, TabEvents } from "../contracts/browser.ts";
import { keyDefinition, type KeyDefinition } from "../lib/keys.ts";
import { KeyedSerial } from "../lib/serial.ts";
import { clip } from "../lib/text.ts";
import { sleep, within } from "../lib/time.ts";
import { type Debuggee, ext } from "../platform/webext.ts";
import type { Evaluated } from "./evaluate.ts";
import { RequestLog } from "./requests.ts";

type DebuggerApi = NonNullable<typeof ext.debugger>;

const PROTOCOL = "1.3";
const IDLE_MS = 5 * 60_000;
/** The debugging bar the extension's first session opens resizes every page; measure after that layout lands. */
const ATTACH_SETTLE_MS = 150;
const COMMAND_TIMEOUT_MS = 10_000;
const CAPTURE_TIMEOUT_MS = 5_000;
const DECLINED_KEY = "oshawott-native-declined";
const MAX_MESSAGE = 500;
const TRACKED = new Set(["XHR", "Fetch"]);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const MODIFIER_BITS: Record<Modifiers[number], number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const BUTTON_BITS: Record<MouseButton, number> = { left: 1, right: 2, middle: 4 };

const modifierMask = (modifiers: Modifiers = []) => modifiers.reduce((mask, name) => mask | MODIFIER_BITS[name], 0);

function keyEvent(type: string, definition: KeyDefinition, modifiers: number, text?: string, command?: string) {
	return {
		type, modifiers, key: definition.key, code: definition.code,
		windowsVirtualKeyCode: definition.keyCode, nativeVirtualKeyCode: definition.keyCode,
		location: definition.location ?? 0,
		...(text === undefined ? {} : { text, unmodifiedText: text }),
		...(command === undefined ? {} : { commands: [command] }),
	};
}

function keyCommands(name: string, modifiers: Modifiers = [], editing?: string): [string, object][] {
	const definition = keyDefinition(name);
	const commands: [string, object][] = [];
	let held = 0;
	for (const modifier of modifiers) {
		held |= MODIFIER_BITS[modifier];
		commands.push(["Input.dispatchKeyEvent", keyEvent("rawKeyDown", keyDefinition(modifier), held)]);
	}
	const shortcut = (held & (MODIFIER_BITS.Control | MODIFIER_BITS.Meta)) !== 0 || editing !== undefined;
	const shifted = (held & MODIFIER_BITS.Shift) !== 0 && definition.text !== undefined && /^[a-z]$/.test(definition.text);
	const text = shortcut ? undefined : shifted ? definition.text!.toUpperCase() : definition.text;
	const pressed = shifted ? { ...definition, key: definition.key.toUpperCase() } : definition;
	commands.push(["Input.dispatchKeyEvent", keyEvent(text === undefined ? "rawKeyDown" : "keyDown", pressed, held, text, editing)]);
	commands.push(["Input.dispatchKeyEvent", keyEvent("keyUp", pressed, held)]);
	for (const modifier of [...modifiers].reverse()) {
		held &= ~MODIFIER_BITS[modifier];
		commands.push(["Input.dispatchKeyEvent", keyEvent("keyUp", keyDefinition(modifier), held)]);
	}
	return commands;
}

class TabState extends RequestLog {
	dialog: Dialog | undefined;
	alerts: string[] = [];
	fileChooser = false;
	downloads: NonNullable<TabEvents["downloads"]> = [];
	buttons = 0;
	button: MouseButton | "none" = "none";
	at = { x: 0, y: 0 };
}

function stuckButtonReleases({ buttons, at }: TabState): InputStep[] {
	const stuck = (Object.keys(BUTTON_BITS) as MouseButton[]).filter((button) => buttons & BUTTON_BITS[button]);
	return stuck.map((button) => ({ kind: "up", ...at, button, clickCount: 1 }));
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
			for (const step of [...stuckButtonReleases(state), ...steps]) {
				if (state.dialog) return { dialog: state.dialog };
				if (step.kind === "pause") {
					await sleep(step.ms);
					continue;
				}
				for (const [method, params] of this.#commands(state, step)) {
					// A command that opens a dialog does not return until the dialog closes.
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

	/** Code that never yields is ended after `ms`. */
	async evaluate(tabId: number, expression: string, ms: number): Promise<Evaluated> {
		this.#require(tabId);
		this.#touch();
		const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true, timeout: ms };
		const { result, exceptionDetails } = await this.#send(tabId, "Runtime.evaluate", params, ms) as
			{ result: { value?: Evaluated }; exceptionDetails?: { text: string; exception?: { description?: string } } };
		if (!exceptionDetails) return result.value ?? {};
		return { error: (exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0]! };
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

	cursor(tabId: number): number | undefined {
		return this.#tabs.get(tabId)?.seq;
	}

	async observe(tabId: number, cursor: number, quietSince?: number): Promise<TabEvents> {
		const state = this.#tabs.get(tabId);
		if (!state) return {};
		const listed = await state.settle(cursor, () => state.dialog !== undefined || this.#tabs.get(tabId) !== state, quietSince);
		const alerts = state.alerts.splice(0);
		const fileChooser = state.fileChooser;
		state.fileChooser = false;
		const downloads = state.downloads.splice(0);
		return {
			...listed,
			...(alerts.length ? { alerts } : {}),
			...(state.dialog ? { dialog: state.dialog } : {}),
			...(fileChooser ? { fileChooser } : {}),
			...(downloads.length ? { downloads } : {}),
		};
	}

	/** A background tab whose page has no picture to give times out. */
	async capture(tabId: number): Promise<string> {
		this.#require(tabId);
		this.#touch();
		const shoot = async () => {
			const { data } = await this.#send(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 85 }, CAPTURE_TIMEOUT_MS) as { data: string };
			return `data:image/jpeg;base64,${data}`;
		};
		try {
			return await shoot();
		} catch {
			// Chromium has been reported to never finish a background tab's screenshot under focus emulation.
			await this.#actFocused(tabId, false);
			try {
				return await shoot();
			} finally {
				await this.#actFocused(tabId, true);
			}
		}
	}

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
				// By default the browser would also keep every response body for this session and send each POST body along
				// with its request.
				this.#send(tabId, "Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 1 }),
				// A file chooser a trusted click opens would be a native window nothing here can close.
				this.#send(tabId, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => undefined),
				this.#actFocused(tabId, true),
			]);
		} catch (error) {
			this.#drop(tabId);
			await api.detach(target).catch(() => undefined);
			throw error;
		}
		if (!barShown) await sleep(ATTACH_SETTLE_MS);
		return state;
	}

	/** A page in the background otherwise runs no animation frames, so what it draws in them never appears. */
	async #actFocused(tabId: number, enabled: boolean): Promise<void> {
		await this.#send(tabId, "Emulation.setFocusEmulationEnabled", { enabled }).catch(() => undefined);
	}

	#send(tabId: number, method: string, params?: object, ms = COMMAND_TIMEOUT_MS): Promise<unknown> {
		return within(ms, this.#api!.sendCommand({ tabId }, method, params), () => { throw new Error(`The page did not answer ${method} within ${ms / 1000} s.`); });
	}

	#commands(state: TabState, step: Exclude<InputStep, { kind: "pause" }>): [string, object][] {
		if (step.kind === "key") return keyCommands(step.key, step.modifiers, step.command);
		if (step.kind === "text") return [["Input.insertText", { text: step.text }]];
		const { x, y } = step;
		state.at = { x, y };
		const mouse = (event: object): [string, object][] => [["Input.dispatchMouseEvent", { x, y, ...event }]];
		switch (step.kind) {
			case "move":
				return mouse({ type: "mouseMoved", button: state.button, buttons: state.buttons, modifiers: modifierMask(step.modifiers) });
			case "wheel":
				return mouse({ type: "mouseWheel", button: "none", deltaX: 0, deltaY: step.deltaY });
			case "down":
				state.buttons |= BUTTON_BITS[step.button];
				state.button = step.button;
				break;
			case "up":
				state.buttons &= ~BUTTON_BITS[step.button];
				if (state.buttons === 0) state.button = "none";
		}
		return mouse({
			type: step.kind === "down" ? "mousePressed" : "mouseReleased",
			button: step.button, buttons: state.buttons, clickCount: step.clickCount, modifiers: modifierMask(step.modifiers),
		});
	}

	#event({ tabId }: Debuggee, method: string, params: unknown) {
		const state = tabId === undefined ? undefined : this.#tabs.get(tabId);
		if (!state || tabId === undefined) return;
		switch (method) {
			case "Page.javascriptDialogOpening": {
				const { type, message, defaultPrompt } = params as { type: Dialog["type"]; message: string; defaultPrompt?: string };
				if (type === "alert") {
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
			case "Page.downloadWillBegin": {
				const { suggestedFilename, url } = params as { suggestedFilename: string; url: string };
				state.downloads.push({ name: clip(suggestedFilename, MAX_MESSAGE), url: clip(url, MAX_MESSAGE) });
				return;
			}
			case "Network.requestWillBeSent": {
				// Each redirect hop repeats the request's id and type.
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
