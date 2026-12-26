import type { Properties } from "@earendil-works/pi-schema";
import { about, arr, bool, bytes, choice, int, map, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { MAX_PAGE_FETCH_BYTES, MAX_PAGE_UPLOAD_BYTES } from "../lib/file-limits.ts";
import { ClickCount, Modifiers, MouseButton } from "./browser.ts";
import { TabHost } from "./hosts.ts";
import { LIMITS } from "./page-limits.ts";

export const PAGE_LINK_LIMITS = { part: 32 * 1024 * 1024, decoded: 64 * 1024 * 1024 } as const;
export const MAX_WAIT_MS = 30_000;
export const MAX_SCROLL_MS = 60_000;

export const PageElement = obj({
	ref: str(),
	role: str(),
	name: str(),
	value: opt(str()),
	checked: opt(bool()),
	disabled: opt(bool()),
	expanded: opt(bool()),
	href: opt(str()),
	offscreen: opt(bool()),
});
export type PageElement = Static<typeof PageElement>;

const shown = {
	url: str(),
	title: str(),
	viewport: obj({ height: int(), scrollY: int(), scrollHeight: int() }),
	elements: arr(PageElement),
	truncated: bool(),
};

const OutlineArgs = obj({ ref: opt(str()), selector: opt(str()), links: opt(bool()) });
export type OutlineArgs = Static<typeof OutlineArgs>;

/** `frames` are the lines standing for frames only their own page script can read, by `framePath`. */
const Outline = obj({ ...shown, lines: arr(str()), frames: arr(obj({ line: int(), path: str() })) });
export type Outline = Static<typeof Outline>;

export const Snapshot = obj({
	...shown,
	text: str(),
	textOffset: int(),
	totalChars: int(),
	elementsTruncated: bool(),
	matched: opt(int()),
});
export type Snapshot = Static<typeof Snapshot>;

const InspectPart = choice(["html", "attributes", "styles", "box"]);
export type InspectPart = Static<typeof InspectPart>;

export const inspectArgs = {
	ref: opt(about(str(), "The element, by its ref; with selector, only its descendants are searched.")),
	selector: opt(about(str(), "Elements this CSS selector matches in the top document (an empty match returns matched: 0 and an empty elements list, not an error); page components and frames are reached by ref.")),
	include: opt(about(arr(InspectPart, { min: 1 }), "Default: all of them.")),
	styles: opt(about(arr(str({ max: 64 }), { min: 1, max: 40 }), "CSS properties; default: common layout and visibility ones.")),
	maxElements: opt(about(int(), `Default ${LIMITS.inspectElements}, at most ${LIMITS.inspectElementsMax}.`)),
	maxHtml: opt(about(int(), `Characters of HTML of each element, default ${LIMITS.html}, at most ${LIMITS.htmlMax}.`)),
};
const InspectArgs = obj(inspectArgs);
export type InspectArgs = Static<typeof InspectArgs>;

const InspectedElement = obj({
	ref: str(),
	tag: str(),
	visible: bool(),
	truncated: bool(),
	attributes: opt(map(str())),
	box: opt(obj({ x: num(), y: num(), width: num(), height: num(), inViewport: bool() })),
	styles: opt(map(str())),
	html: opt(str()),
});
export type InspectedElement = Static<typeof InspectedElement>;

export const Inspection = obj({
	url: str(),
	matched: int(),
	truncated: bool(),
	elements: arr(InspectedElement),
});
export type Inspection = Static<typeof Inspection>;

export const extractArgs = {
	selector: about(str({ min: 1 }), "CSS selector of the items, in the top document."),
	ref: opt(about(str(), "Only items inside this element.")),
	fields: opt(about(map(str({ max: 300 })),
		"What to read in each item, by name. A CSS selector gives the text of its first match, \"\" that of the item itself; " +
		"selector@attribute gives an attribute: a@href and img@src as absolute URLs, input@value as it is now. " +
		"One that matches nothing is left out of the record. Default: the item's text.")),
	limit: opt(about(int(), `Default ${LIMITS.extractItems}, at most ${LIMITS.extractItemsMax}.`)),
	scroll: opt(about(int(), "Scroll on through the list, down from where it is now, up to this many screens, and collect what loads: for feeds and lists that load or " +
		`drop items as they scroll. At most ${LIMITS.extractScreens}, and a minute in all. Default 0. Some pages load nothing more in a background tab: tab_activate it first.`)),
	key: opt(about(str(), "The field that identifies an item, such as its link, so that an item read again while scrolling counts once even if other fields changed.")),
};
const ExtractArgs = obj(extractArgs);
export type ExtractArgs = Static<typeof ExtractArgs>;

export const Extraction = obj({
	url: str(),
	matched: int(),
	truncated: bool(),
	items: arr(obj({ ref: str(), text: opt(str()), fields: opt(map(str())) })),
	/** False also in a background tab, where the end cannot be told. */
	ended: opt(bool()),
});
export type Extraction = Static<typeof Extraction>;

/** In CSS pixels of the viewport of the document the page script runs in. */
const Point = obj({ x: num(), y: num() });
export type Point = Static<typeof Point>;

const Spot = union([obj({ ref: str() }), Point]);
export type Spot = Static<typeof Spot>;

const Expected = union([obj({ selector: str() }), obj({ text: str({ min: 1 }) })]);
export type Expected = Static<typeof Expected>;

const start = { native: bool(), receiptId: str() };

const Performed = obj({ detail: str(), value: opt(str()) });
export type Performed = Static<typeof Performed>;

/** `done` with page events, or `aim` for the caller to perform with native input. */
const outcome = <const A extends Properties>(aim: A) => union([obj({ done: Performed }), obj({ aim: obj(aim) })]);

export const pageChanges = {
	url: str(),
	title: str(),
	appeared: opt(arr(str())),
	appearedMore: opt(int()),
	target: opt(PageElement),
	targetGone: opt(bool()),
	errors: opt(arr(str())),
	scrolled: opt(str()),
};
const PageChanges = obj(pageChanges);
export type PageChanges = Static<typeof PageChanges>;

const Upload = obj({ name: str(), type: str(), data: bytes({ max: MAX_PAGE_UPLOAD_BYTES }) });
export type Upload = Static<typeof Upload>;

const PageRequest = obj({
	origin: str(), url: str(), method: oneOf("GET", "HEAD", "POST"), headers: opt(map(str())), body: opt(str()),
});
export type PageRequest = Static<typeof PageRequest>;

const PageResponse = obj({
	status: int(), statusText: str(), url: str(), contentType: str(), body: bytes({ max: MAX_PAGE_FETCH_BYTES }),
});
export type PageResponse = Static<typeof PageResponse>;

export const Page = remote("oshawott.page", {
	version: 13,
	params: { tabId: int(), frameId: int() },
	hostAddress: TabHost,
	methods: {
		outline: method(OutlineArgs, Outline),
		inspect: method(InspectArgs, Inspection),
		extract: method(ExtractArgs, Extraction),
		describe: method(Spot, obj({ role: str(), name: str() })),
		viewport: method(undefined, obj({ width: num(), height: num(), dpr: num() })),
		/** The frame's content origin; `reach` first scrolls those points of it into view, `covered` if one still cannot be pressed. */
		frame: method(obj({ path: str(), reach: opt(arr(Point)) }), obj({ x: num(), y: num(), covered: opt(bool()) })),
		wait: method(obj({ expected: Expected, gone: bool(), timeoutMs: int({ min: 0, max: MAX_WAIT_MS }) }), obj({ ok: bool(), detail: str() })),

		click: method(obj({ at: Spot, button: MouseButton, count: ClickCount, modifiers: Modifiers, ...start }), outcome({ detail: str(), at: Point })),
		hover: method(obj({ at: Spot, ...start }), outcome({ detail: str(), at: Point })),
		/** Without `ref`, the focused field; `selectAll` when the caller must select what the text replaces. */
		type: method(obj({ ref: opt(str()), text: str(), submit: bool(), ...start }), outcome({ detail: str(), selectAll: bool() })),
		press: method(obj({ ref: opt(str()), key: str({ max: 32 }), modifiers: Modifiers, ...start }), outcome({ detail: str() })),
		drag: method(obj({ from: Spot, to: Spot, ...start }), outcome({ detail: str(), from: Point, to: Point })),
		/** Without `pixels`, brings `at` into view, or scrolls a screenful down. */
		scroll: method(obj({ at: opt(Spot), pixels: opt(int()), ...start }), outcome({ at: Point, deltaY: num() })),
		select: method(obj({ ref: str(), option: str(), receiptId: str() }), Performed),
		upload: method(obj({ ref: str(), files: arr(Upload, { min: 1, max: 10 }), receiptId: str() }), Performed),

		/** Requests a URL of `origin` with the user's cookies; throws when the document is no longer of that origin. */
		fetch: method(PageRequest, union([PageResponse, obj({ failed: str() })])),

		/** Omits the `value` of a password field; `note` says the page did not keep `text`. */
		field: method(obj({ ref: str(), text: str() }), obj({ value: opt(str()), note: opt(str()) })),
		/** Starts a receipt here for an action performed in another document of the tab. */
		begin: method(obj({ receiptId: str() })),
		changes: method(obj({ receiptId: str(), ref: opt(str()) }), union([PageChanges, nul()])),
	},
});
