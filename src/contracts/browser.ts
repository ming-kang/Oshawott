import { arr, bool, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { BrokerHost } from "./hosts.ts";

export const MODIFIERS = ["Alt", "Control", "Meta", "Shift"] as const;

/** A JavaScript dialog the page opened: while one is open, the page's scripts, the page tools' included, are frozen. */
export const DialogSchema = obj({
	type: oneOf("alert", "confirm", "prompt", "beforeunload"),
	message: str(),
	defaultPrompt: opt(str()),
});

/** An XHR or fetch the page made during an action. */
export const RequestSchema = obj({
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
	/** The tab's group when it is in one: openTab returns the group it put the new tab in. */
	groupId: opt(int()),
});
export type Tab = Static<typeof TabSchema>;

export type Dialog = Static<typeof DialogSchema>;
export type Request = Static<typeof RequestSchema>;

/**
 * One step of native input, in top-viewport CSS pixels: the pointer moves, presses, releases or scrolls; a key is
 * pressed and released with `modifiers` held; text is inserted as an input method would; or the input pauses.
 */
export const InputStep = obj({
	kind: oneOf("move", "down", "up", "wheel", "key", "text", "pause"),
	x: opt(num()),
	y: opt(num()),
	button: opt(oneOf("left", "right", "middle")),
	clickCount: opt(int({ min: 1, max: 3 })),
	deltaX: opt(num()),
	deltaY: opt(num()),
	key: opt(str({ max: 32 })),
	text: opt(str()),
	/** key: editing commands the key runs, as "selectAll" — the same on every platform, unlike its shortcut. */
	commands: opt(arr(str({ max: 32 }), { max: 4 })),
	modifiers: opt(arr(oneOf(...MODIFIERS), { max: MODIFIERS.length })),
	ms: opt(int({ min: 0, max: 1_000 })),
});
export type InputStep = Static<typeof InputStep>;

/** Why native input is not driving a tab: no debugger here, the user stopped it, or another debugger (DevTools) holds the tab. */
export const NativeUnavailable = oneOf("unsupported", "declined", "busy", "failed");
export type NativeUnavailable = Static<typeof NativeUnavailable>;

export const Browser = remote("oshawott.browser", {
	version: 10,
	params: {},
	hostAddress: () => BrokerHost(),
	methods: {
		listTabs: method(undefined, arr(TabSchema)),
		activeTab: method(obj({ windowId: opt(int()) }), union([TabSchema, nul()])),
		getTab: method(obj({ tabId: int() }), union([TabSchema, nul()])),
		/** `group`: put the new tab in that tab group when it still exists, else in this extension's own group. */
		openTab: method(obj({ url: str(), active: opt(bool()), group: opt(union([int(), nul()])) }), TabSchema),
		/** Loads `url` in the tab, or moves in its history (`back`, `forward`, `reload`); returns once the page has loaded. */
		navigateTab: method(obj({ tabId: int(), url: opt(str()), history: opt(oneOf("back", "forward", "reload")) }), TabSchema),
		activateTab: method(obj({ tabId: int() }), TabSchema),
		closeTab: method(obj({ tabId: int() })),
		/**
		 * The tab after an action: waits briefly for a navigation the action started and for that load to finish, then —
		 * with the `cursor` `watch` returned before the action — for the XHR and fetch requests it started. Reports those
		 * requests and, on a tab native input drives, alerts the page showed (accepted at once) and a dialog left open.
		 */
		settle: method(obj({ tabId: int(), cursor: opt(int()) }), obj({
			tab: TabSchema,
			requests: opt(arr(RequestSchema)),
			requestsMore: opt(bool()),
			alerts: opt(arr(str())),
			dialog: opt(DialogSchema),
			fileChooser: opt(bool()),
		})),
		/**
		 * A JPEG of the tab's viewport as a data URL. With `native`, the debugger captures that very tab, in the
		 * background too when it can; otherwise the tab must be the active one of its window, except where the browser
		 * captures tabs by id (Firefox).
		 */
		capture: method(obj({ tabId: int(), native: opt(bool()) }), obj({ dataUrl: str() })),
		/** One id per browser session, kept in storage.session; tab ids repeat after a restart, this does not. */
		session: method(undefined, str()),
		/**
		 * Brings the page host of `tabId` up: injects the page bundle when the tab has none. The page then connects
		 * its Port and the Engine's route to `TabHost({ tabId })` completes.
		 */
		attach: method(obj({ tabId: int() })),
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
		/** Runs native input steps on an attached tab; stops early, reporting it, when a dialog opens. */
		input: method(obj({ tabId: int(), steps: arr(InputStep, { min: 1, max: 64 }) }), obj({ dialog: opt(DialogSchema) })),
		/** The dialog open on an attached tab, if any; waits up to `waitMs` for one to open. */
		dialog: method(obj({ tabId: int(), waitMs: opt(int({ min: 0, max: 120_000 })) }), union([DialogSchema, nul()])),
		answerDialog: method(obj({ tabId: int(), accept: bool(), text: opt(str()) })),
		/** Lets go of every tab now; `forget` also forgets that the user stopped native input. */
		releaseNative: method(obj({ forget: opt(bool()) })),
		/** Shows `text` on the toolbar button (empty clears it): how many chats wait for the user while the panel is closed. */
		badge: method(obj({ text: str({ max: 4 }) })),
	},
});
