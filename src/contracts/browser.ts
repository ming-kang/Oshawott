import { arr, bool, choice, int, lit, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { BrokerHost } from "./hosts.ts";

/** While a dialog is open, the page's scripts, the page tools' included, are frozen. */
const DialogSchema = obj({
	type: oneOf("alert", "confirm", "prompt", "beforeunload"),
	message: str(),
	defaultPrompt: opt(str()),
});

const RequestSchema = obj({
	method: str(),
	url: str(),
	status: opt(int()),
	error: opt(str()),
	pending: opt(bool()),
});

export const TabSchema = obj({
	tabId: int(),
	windowId: int(),
	url: str(),
	title: str(),
	active: bool(),
	/** Only openTab sets it: the group it put the new tab in. */
	groupId: opt(int()),
});
export type Tab = Static<typeof TabSchema>;

const FrameSchema = obj({
	frameId: int(),
	/** Its `framePath`. */
	path: str(),
	url: str(),
	/** What the refs its page script gives begin with, once it has one. */
	refs: opt(str()),
});
export type Frame = Static<typeof FrameSchema>;

export const HistoryMove = choice(["back", "forward", "reload"]);
export type HistoryMove = Static<typeof HistoryMove>;

export type Dialog = Static<typeof DialogSchema>;
export type Request = Static<typeof RequestSchema>;

export const MouseButton = choice(["left", "right", "middle"]);
export type MouseButton = Static<typeof MouseButton>;
export const ClickCount = int({ min: 1, max: 3 });
export const Modifiers = arr(choice(["Alt", "Control", "Meta", "Shift"]), { max: 4 });
export type Modifiers = Static<typeof Modifiers>;

const at = { x: num(), y: num() };

/** In top-viewport CSS pixels. A key is pressed and released with `modifiers` held; text is inserted as an input method would. */
export const InputStep = union([
	obj({ kind: lit("move"), ...at, modifiers: opt(Modifiers) }),
	obj({ kind: oneOf("down", "up"), ...at, button: MouseButton, clickCount: ClickCount, modifiers: opt(Modifiers) }),
	obj({ kind: lit("wheel"), ...at, deltaY: num() }),
	/** `command`: the editing command the key runs — the same on every platform, unlike its shortcut. */
	obj({ kind: lit("key"), key: str({ max: 32 }), command: opt(lit("selectAll")), modifiers: opt(Modifiers) }),
	obj({ kind: lit("text"), text: str() }),
	obj({ kind: lit("pause"), ms: int({ min: 0, max: 1_000 }) }),
]);
export type InputStep = Static<typeof InputStep>;

/** What a tab did after an action, as the browser saw it: `alerts` were accepted at once; `dialog` is still open. */
export const tabEvents = {
	requests: opt(arr(RequestSchema)),
	requestsMore: opt(bool()),
	alerts: opt(arr(str())),
	dialog: opt(DialogSchema),
	fileChooser: opt(bool()),
	/** Files the browser began to save. */
	downloads: opt(arr(obj({ name: str(), url: str() }))),
};
const TabEvents = obj(tabEvents);
export type TabEvents = Static<typeof TabEvents>;

/** Why native input is not driving a tab: no debugger here, the user stopped it, or another debugger (DevTools) holds the tab. */
export const NativeUnavailable = oneOf("unsupported", "declined", "busy", "failed");
export type NativeUnavailable = Static<typeof NativeUnavailable>;

export const Browser = remote("oshawott.browser", {
	version: 12,
	params: {},
	hostAddress: () => BrokerHost(),
	methods: {
		listTabs: method(undefined, arr(TabSchema)),
		activeTab: method(undefined, union([TabSchema, nul()])),
		getTab: method(obj({ tabId: int() }), union([TabSchema, nul()])),
		/**
		 * `group`: put the new tab in that tab group when it still exists, else in this extension's own group. With `native`,
		 * here and in `navigateTab`, the debugger has a tab in the background draw its page as if it were in front.
		 */
		openTab: method(obj({ url: str(), active: opt(bool()), group: opt(int()), native: opt(bool()) }), TabSchema),
		navigateTab: method(obj({ tabId: int(), to: union([obj({ url: str() }), obj({ history: HistoryMove })]), native: opt(bool()) }), TabSchema),
		activateTab: method(obj({ tabId: int() }), TabSchema),
		closeTab: method(obj({ tabId: int() })),
		/**
		 * The tab after an action: waits briefly for a navigation the action started and for that load to finish, then —
		 * with the `cursor` `watch` returned before the action — for the XHR and fetch requests it started. Alerts, dialogs and
		 * file choosers are known only on a tab native input drives.
		 */
		settle: method(obj({ tabId: int(), cursor: opt(int()) }), obj({ tab: TabSchema, ...tabEvents })),
		/**
		 * A JPEG of the tab's viewport as a data URL. With `native`, the debugger captures that very tab, in the
		 * background too when it can; otherwise the tab must be the active one of its window, except where the browser
		 * captures tabs by id (Firefox).
		 */
		capture: method(obj({ tabId: int(), native: opt(bool()) }), obj({ dataUrl: str() })),
		/** One id per browser session, kept in storage.session; tab ids repeat after a restart, this does not. */
		session: method(undefined, str()),
		/**
		 * Brings the page host of one of the tab's frames up: injects the page bundle when it has none. The page then
		 * connects its Port and the Engine's route to its `TabHost` completes.
		 */
		attach: method(obj({ tabId: int(), frameId: int() })),
		/**
		 * The documents of a tab that no page script speaks for but their own: the page itself and the frames from another
		 * site than what is around them. With `refs`, just the page itself when those are its own.
		 */
		frames: method(obj({ tabId: int(), refs: opt(str()) }), arr(FrameSchema)),
		/** Waits for site access to the tab; fails at once while a JavaScript dialog freezes its page. */
		siteAccess: method(obj({ tabId: int() })),
		/**
		 * Arms the Engine's wakeup from Durable's `Wake` (`onWake`): an alarm at `at`, a recovery heartbeat while
		 * `active`, none when both are absent. The alarm brings the Engine back, which reopens and resumes. Without
		 * active work, the debugger lets go of every tab.
		 */
		armWake: method(obj({ active: bool(), at: opt(num()) })),
		/**
		 * Readies the tab for an action about to start. With `native`, attaches the debugger for native input, or gives
		 * the `reason` it cannot. Watches the tab's XHR and fetch requests: `cursor` marks those so far, for `settle`;
		 * absent where the browser cannot watch them.
		 */
		watch: method(obj({ tabId: int(), native: opt(bool()) }), obj({ cursor: opt(int()), reason: opt(NativeUnavailable) })),
		/** Runs the body of an async function in the page's own world. `value` is what it returned, as JSON. */
		evaluate: method(obj({ tabId: int(), code: str() }), obj({ value: opt(str()), error: opt(str()) })),
		/** Stops early, reporting it, when a dialog opens. */
		input: method(obj({ tabId: int(), steps: arr(InputStep, { min: 1, max: 64 }) }), obj({ dialog: opt(DialogSchema) })),
		dialog: method(obj({ tabId: int(), waitMs: opt(int({ min: 0, max: 120_000 })) }), union([DialogSchema, nul()])),
		answerDialog: method(obj({ tabId: int(), accept: bool(), text: opt(str()) })),
		/** `forget` also forgets that the user stopped native input. */
		releaseNative: method(obj({ forget: opt(bool()) })),
		badge: method(obj({ text: str({ max: 4 }) })),
	},
});
