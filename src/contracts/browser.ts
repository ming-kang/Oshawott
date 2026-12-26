import { arr, bool, choice, int, lit, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { BrokerHost } from "./hosts.ts";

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

export const tabFields = {
	tabId: int(),
	windowId: int(),
	url: str(),
	title: str(),
	active: bool(),
	groupId: opt(int()),
};
export const TabSchema = obj(tabFields);
export type Tab = Static<typeof TabSchema>;

const FrameSchema = obj({
	frameId: int(),
	path: str(),
	url: str(),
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

/** In top-viewport CSS pixels. */
export const InputStep = union([
	obj({ kind: lit("move"), ...at, modifiers: opt(Modifiers) }),
	obj({ kind: oneOf("down", "up"), ...at, button: MouseButton, clickCount: ClickCount, modifiers: opt(Modifiers) }),
	obj({ kind: lit("wheel"), ...at, deltaY: num() }),
	obj({ kind: lit("key"), key: str({ max: 32 }), command: opt(lit("selectAll")), modifiers: opt(Modifiers) }),
	obj({ kind: lit("text"), text: str() }),
	obj({ kind: lit("pause"), ms: int({ min: 0, max: 1_000 }) }),
]);
export type InputStep = Static<typeof InputStep>;

/** `alerts` were already accepted; `dialog` is still open and freezes the page's scripts. */
export const tabEvents = {
	requests: opt(arr(RequestSchema)),
	requestsMore: opt(bool()),
	alerts: opt(arr(str())),
	dialog: opt(DialogSchema),
	fileChooser: opt(bool()),
	downloads: opt(arr(obj({ name: str(), url: str() }))),
};
const TabEvents = obj(tabEvents);
export type TabEvents = Static<typeof TabEvents>;

export const NativeUnavailable = oneOf("unsupported", "declined", "busy", "failed");
export type NativeUnavailable = Static<typeof NativeUnavailable>;

export const Browser = remote("oshawott.browser", {
	version: 14,
	params: {},
	hostAddress: () => BrokerHost(),
	methods: {
		listTabs: method(undefined, arr(TabSchema)),
		activeTab: method(undefined, union([TabSchema, nul()])),
		getTab: method(obj({ tabId: int() }), union([TabSchema, nul()])),
		/** Joins the tab group `group` if it still exists, else this extension's own; `groupId` tells which. */
		openTab: method(obj({ url: str(), active: opt(bool()), group: opt(int()), native: opt(bool()) }), TabSchema),
		/**
		 * Keeps those of `tabIds` that `opener` opened, not the user: groups them and, if `opener` is in the background,
		 * mutes them and hands the window back to `front`.
		 */
		adoptTabs: method(obj({ opener: int(), tabIds: arr(int()), group: opt(int()), front: opt(int()) }), obj({ tabs: arr(TabSchema), groupId: opt(int()) })),
		navigateTab: method(obj({ tabId: int(), to: union([obj({ url: str() }), obj({ history: HistoryMove })]), native: opt(bool()) }), TabSchema),
		activateTab: method(obj({ tabId: int() }), TabSchema),
		closeTab: method(obj({ tabId: int() })),
		/** Alerts, dialogs and file choosers are reported only where native input is attached. */
		settle: method(obj({ tabId: int(), cursor: opt(int()) }), obj({ tab: TabSchema, ...tabEvents })),
		capture: method(obj({ tabId: int(), native: opt(bool()) }), obj({ dataUrl: str() })),
		/** Tab ids repeat after a browser restart; this id does not. */
		session: method(undefined, str()),
		/** Resolves once the page script is injected, before its `TabHost` is connected. */
		attach: method(obj({ tabId: int(), frameId: int() })),
		/** Omits frames their parent's page script can read; if the page itself still has `refs`, returns only the page. */
		frames: method(obj({ tabId: int(), refs: opt(str()) }), arr(FrameSchema)),
		/** Waits for the user to grant access; fails at once while a dialog is open. */
		siteAccess: method(obj({ tabId: int() })),
		/** Inactive also detaches the debugger from every tab. */
		armWake: method(obj({ active: bool(), at: opt(num()) })),
		/** `cursor` is for `settle`, absent where requests cannot be watched; `reason` is why native input is not attached. */
		watch: method(obj({ tabId: int(), native: opt(bool()) }), obj({ cursor: opt(int()), reason: opt(NativeUnavailable) })),
		/** `code` is the body of an async function run in the page's own world; `value` is its result as JSON. */
		evaluate: method(obj({ tabId: int(), code: str() }), obj({ value: opt(str()), error: opt(str()) })),
		/** Stops at the first dialog that opens and returns it. */
		input: method(obj({ tabId: int(), steps: arr(InputStep, { min: 1, max: 64 }) }), obj({ dialog: opt(DialogSchema) })),
		dialog: method(obj({ tabId: int(), waitMs: opt(int({ min: 0, max: 120_000 })) }), union([DialogSchema, nul()])),
		answerDialog: method(obj({ tabId: int(), accept: bool(), text: opt(str()) })),
		/** `forget` also forgets that the user stopped native input. */
		releaseNative: method(obj({ forget: opt(bool()) })),
		/** Shows nothing unless the user has allowed notifications. */
		notify: method(obj({ version: int(), title: str(), message: str() })),
		badge: method(obj({ text: str({ max: 4 }) })),
	},
});
