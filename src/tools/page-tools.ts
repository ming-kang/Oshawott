// Durable records intent before execute(): after an interruption, only `safe` calls replay.
import type { Properties, StaticObject } from "@earendil-works/pi-schema";
import { arr, bool, int, map, num, obj, oneOf, opt, type Schema, type Static, str } from "../lib/chord.ts";
import { LIMITS } from "./page-limits.ts";

export interface PageToolSpec<A extends Properties = Properties, R extends Schema = Schema> {
	readonly description: string;
	readonly args: A;
	readonly result: R;
	readonly replay: "safe" | "unsafe";
	/** Who may call the tool, as Durable's tool `callers`: by default the model and code mode scripts. */
	readonly callers?: readonly ("model" | "tools")[];
}

function spec<const A extends Properties, R extends Schema>(tool: PageToolSpec<A, R>): PageToolSpec<A, R> {
	return tool;
}

export const Element = obj({
	ref: str(),
	role: str(),
	name: str(),
	/** State, present only when it applies: a field's text (never a password), a checkbox's tick, a link's target. */
	value: opt(str()),
	checked: opt(bool()),
	disabled: opt(bool()),
	expanded: opt(bool()),
	href: opt(str()),
	/** A visible element entirely outside the viewport: scroll to it before acting on it. */
	offscreen: opt(bool()),
});

export type SnapshotElement = Static<typeof Element>;

const Table = obj({
	ref: str(),
	caption: opt(str()),
	headers: arr(str()),
	rows: arr(arr(str())),
	truncated: bool(),
});

const List = obj({
	ref: str(),
	kind: oneOf("ul", "ol", "dl"),
	items: arr(str()),
	truncated: bool(),
});

export const Structure = obj({ tables: arr(Table), lists: arr(List), truncated: bool() });

export const SnapshotResult = obj({
	url: str(),
	title: str(),
	text: str(),
	truncated: bool(),
	/** Where `text` starts in the page text, and its full length, so a cut text can be continued. */
	textOffset: int(),
	totalChars: int(),
	elements: arr(Element),
	/** True when `elements` reached the cap and more interactive elements exist. */
	elementsTruncated: bool(),
	structure: opt(Structure),
	/** Frames from another site, which no snapshot reads into, with their boxes in viewport CSS pixels. */
	frames: opt(arr(obj({ url: str(), x: num(), y: num(), width: num(), height: num() }))),
	/** The top viewport's height and scroll position, the `offscreen` marks' frame of reference. */
	viewport: opt(obj({ height: int(), scrollY: int(), scrollHeight: int() })),
});

export const INSPECT_PARTS = ["html", "attributes", "styles", "box"] as const;

const Inspected = obj({
	ref: str(),
	tag: str(),
	visible: bool(),
	truncated: bool(),
	attributes: opt(map(str())),
	box: opt(obj({ x: num(), y: num(), width: num(), height: num(), inViewport: bool() })),
	styles: opt(map(str())),
	html: opt(str()),
});

export const InspectResult = obj({
	url: str(),
	matched: int(),
	truncated: bool(),
	elements: arr(Inspected),
});

export const ExtractResult = obj({
	url: str(),
	/** The visible items the selector matched; `truncated` when `items` stops short of them or a value was cut. */
	matched: int(),
	truncated: bool(),
	items: arr(obj({ ref: str(), text: opt(str()), fields: opt(map(str())) })),
});

export const MODIFIERS = ["Alt", "Control", "Meta", "Shift"] as const;
/**
 * page_wait's bounds. The Engine watches in `slice`-long page calls, so a reload in between does not end a long wait;
 * past `live` the call parks between checks `poll` apart, holding no Engine.
 */
export const WAIT = { default: 5_000, max: 86_400_000, slice: 30_000, live: 600_000, poll: 60_000 } as const;

/** A JavaScript dialog the page opened: while one is open, the page's scripts, the page tools' included, are frozen. */
export const DialogSchema = obj({
	type: oneOf("alert", "confirm", "prompt", "beforeunload"),
	message: str(),
	defaultPrompt: opt(str()),
});

/** An XHR or fetch the page made during an action, as native input saw it. */
export const RequestSchema = obj({
	method: str(),
	url: str(),
	status: opt(int()),
	error: opt(str()),
	pending: opt(bool()),
});

export const Done = obj({
	ok: bool(),
	detail: opt(str()),
	/** The field's actual value after page_type or page_select, which may differ from what was given. */
	value: opt(str()),
	/** The page state the action's receipt observed, when the Engine could read it. */
	page: opt(obj({
		url: str(),
		title: str(),
		navigated: bool(),
		opened: arr(str()),
		/** Interactive elements that appeared during the action, and whether more than `appeared` exist. */
		appeared: opt(arr(Element)),
		appearedMore: opt(bool()),
		/** The acted element's current line, or `targetGone` when it left the page. */
		target: opt(Element),
		targetGone: opt(bool()),
		/** Tabs the action opened. */
		newTabs: opt(arr(obj({ tabId: int(), url: str(), title: str() }))),
		/** With native input: the XHR and fetch requests the action started, and whether more than these exist. */
		requests: opt(arr(RequestSchema)),
		requestsMore: opt(bool()),
		/** With native input: what alerts said (each accepted at once), and a dialog the page waits on. */
		alerts: opt(arr(str())),
		dialog: opt(DialogSchema),
		/** With native input: the page asked for files, which only page_upload can give. */
		fileChooser: opt(bool()),
		/** Uncaught errors the page's scripts threw after the action began. */
		errors: opt(arr(str())),
	})),
});

export const pageTools = {
	page_snapshot: spec({
		description:
			"Read the page: its URL, title, visible text, and the interactive elements with a `ref` each — " +
			"reaching into page components and same-origin frames. Refs stay valid for the whole page until it " +
			"navigates, and a scoped snapshot never invalidates them. `ref` or `selector` (its first match, top " +
			"document only — selectors never reach into page components or frames, refs do) limits the snapshot to " +
			"that element's subtree; `structure` adds the visible tables and lists as data; `textOffset` continues a " +
			"cut page text from that character offset. `offscreen` marks elements outside the viewport: scroll to " +
			"them before acting. `frames` lists frames from other sites, which no snapshot reads: page_screenshot " +
			"shows them. A selector that matches nothing is an error.",
		args: {
			maxChars: opt(int({ min: 200, max: 200_000 })),
			ref: opt(str()),
			selector: opt(str()),
			structure: opt(bool()),
			textOffset: opt(int({ min: 0 })),
		},
		result: SnapshotResult,
		replay: "safe",
	}),
	page_inspect: spec({
		description:
			"Inspect elements by a `ref` from a snapshot or by a CSS `selector`: their outer HTML, attributes, " +
			"computed styles and bounding box in viewport CSS pixels (the space page_screenshot regions and " +
			"page_click coordinates use). `include` picks parts (default all); `styles` names CSS properties (default " +
			"common layout and visibility ones). Each element gets a `ref` usable by the other page tools. A selector " +
			"matches only the top document — page components and frames are reached through refs — and one that " +
			"matches nothing is an error.",
		args: {
			ref: opt(str()),
			selector: opt(str()),
			include: opt(arr(oneOf(...INSPECT_PARTS), { min: 1 })),
			styles: opt(arr(str({ max: 64 }), { min: 1, max: 40 })),
			maxElements: opt(int({ min: 1, max: LIMITS.inspectElementsMax })),
			maxHtml: opt(int({ min: 100, max: LIMITS.htmlMax })),
		},
		result: InspectResult,
		replay: "safe",
	}),
	page_extract: spec({
		description:
			"Read repeated items — results, cards, rows, comments — as records, for scripts that collect them across " +
			"pages. Each visible element matching `selector` (top document; within `ref`'s subtree when given) is one " +
			"record with its own `ref` for the other page tools. `fields` names the values to read in each item: a " +
			"CSS selector whose first match gives its text (`\"\"` is the item itself), and `selector@attribute` its " +
			"attribute instead (`a@href`, `img@src` come back as absolute URLs, `input@value` as the current value). " +
			"A field nothing matches is left out of that record. Without `fields`, each record has the item's text. " +
			`\`limit\` caps the items (default ${LIMITS.extractItems}). No match is an empty list, not an error.`,
		args: {
			selector: str({ min: 1 }),
			fields: opt(map(str({ max: 300 }))),
			ref: opt(str()),
			limit: opt(int({ min: 1, max: LIMITS.extractItemsMax })),
		},
		result: ExtractResult,
		replay: "safe",
		callers: ["tools"],
	}),
	page_click: spec({
		description:
			"Click the element with this `ref`, or at viewport coordinates `x`/`y` (the space of page_screenshot " +
			"and page_inspect's `box`, for things no snapshot names like canvas controls): pass a ref, or x and y " +
			"together. The target is scrolled into view, pressed and released as a pointer would. `button` makes " +
			"it a right or middle click, `count` a double or triple click, `modifiers` holds keys during it. Use it " +
			"for buttons, links, checkboxes, radios, tabs and menu items. The result reports what changed — a " +
			"navigation, an opened dialog, elements that appeared, a tab the click opened — so a new snapshot is " +
			"often unnecessary; take one when refs went stale or you need to see more.",
		args: {
			ref: opt(str()),
			x: opt(num()),
			y: opt(num()),
			button: opt(oneOf("left", "right", "middle")),
			count: opt(int({ min: 1, max: 3 })),
			modifiers: opt(arr(oneOf(...MODIFIERS), { max: MODIFIERS.length })),
		},
		result: Done,
		replay: "unsafe",
	}),
	page_type: spec({
		description:
			"Type text into the text field or editable element with this `ref`, replacing its content; `submit` presses " +
			"Enter after it. A ref naming a page component types into the field it hosts inside. Without `ref` it types " +
			"into the field that has the keyboard focus — with native input, also one inside another site's frame, " +
			"focused by a page_click at its coordinates. Not for dropdowns (page_select) or checkboxes (page_click). " +
			"The result reports the value the field actually holds, which the page may have reformatted or rejected.",
		args: { ref: opt(str()), text: str(), submit: opt(bool()) },
		result: Done,
		replay: "unsafe",
	}),
	page_select: spec({
		description:
			"Choose an option of the `<select>` with this `ref`, by the option's visible label or its value. " +
			"The result reports the option actually selected.",
		args: { ref: str(), option: str() },
		result: Done,
		replay: "unsafe",
	}),
	page_press: spec({
		description:
			"Press a key (Enter, Escape, Tab, ArrowDown, a letter…) on the element with this `ref`, or on the focused " +
			"element. Enter submits a field's form and activates a button or link. It sends key events to the page: it " +
			"does not type text (page_type) and cannot trigger browser shortcuts.",
		args: { key: str({ min: 1, max: 32 }), ref: opt(str()), modifiers: opt(arr(oneOf(...MODIFIERS), { max: MODIFIERS.length })) },
		result: Done,
		replay: "unsafe",
	}),
	page_hover: spec({
		description: "Move the pointer over the element with this `ref`, to open a hover menu or tooltip.",
		args: { ref: str() },
		result: Done,
		replay: "safe",
	}),
	page_drag: spec({
		description:
			"Drag from the element with this `ref` — or from viewport point `x`/`y` — and drop on the element with " +
			"`toRef`, or at point `toX`/`toY`, as a pointer would: reordering lists, moving cards between columns, " +
			"sliders, canvas objects. Both ends must be on screen together. The result reports what changed.",
		args: { ref: opt(str()), x: opt(num()), y: opt(num()), toRef: opt(str()), toX: opt(num()), toY: opt(num()) },
		result: Done,
		replay: "unsafe",
	}),
	page_scroll: spec({
		description: "Scroll the element with this `ref` into view, or the page by `pixels` (negative scrolls up).",
		args: { ref: opt(str()), pixels: opt(int()) },
		result: Done,
		replay: "safe",
	}),
	page_wait: spec({
		description:
			"Wait until a visible element matches `selector` or the page shows `text` (`gone`: until it no longer does), " +
			`at most \`timeoutMs\` (default ${WAIT.default}; up to ${WAIT.max}, a day, for work the page finishes later, ` +
			"such as an export or a report — the page may reload or navigate meanwhile; past ten minutes the page is checked " +
			"about once a minute, and the user can stop the wait). With neither, just waits that long. " +
			"`ok` is false when the time ran out. `selector` matches the top document only: it does not reach " +
			"into page components or frames. Use it after an action whose result loads later.",
		args: {
			selector: opt(str()),
			text: opt(str({ min: 1 })),
			gone: opt(bool()),
			timeoutMs: opt(int({ min: 0, max: WAIT.max })),
		},
		result: Done,
		replay: "safe",
	}),
} as const;

export type PageToolName = keyof typeof pageTools;

export const Described = obj({ role: str(), name: str() });

export type PageToolArgs<N extends PageToolName> = StaticObject<(typeof pageTools)[N]["args"]>;
