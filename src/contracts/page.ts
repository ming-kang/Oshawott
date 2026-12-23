import type { Properties } from "@earendil-works/pi-schema";
import { arr, bool, bytes, int, map, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { MAX_FILE_BYTES } from "../lib/file-limits.ts";
import { ClickCount, Modifiers, MouseButton } from "./browser.ts";
import { TabHost } from "./hosts.ts";
import { LIMITS } from "./page-limits.ts";

export const PAGE_LINK_LIMITS = { part: 32 * 1024 * 1024, decoded: 64 * 1024 * 1024 } as const;
export const MAX_WAIT_MS = 30_000;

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

const Structure = obj({ tables: arr(Table), lists: arr(List), truncated: bool() });
export type Structure = Static<typeof Structure>;

const Frame = obj({ url: str(), x: num(), y: num(), width: num(), height: num() });
export type Frame = Static<typeof Frame>;

export const snapshotArgs = {
	maxChars: opt(int({ min: 200, max: 200_000 })),
	ref: opt(str()),
	selector: opt(str()),
	structure: opt(bool()),
	textOffset: opt(int({ min: 0 })),
};
const SnapshotArgs = obj(snapshotArgs);
export type SnapshotArgs = Static<typeof SnapshotArgs>;

export const Snapshot = obj({
	url: str(),
	title: str(),
	text: str(),
	truncated: bool(),
	textOffset: int(),
	totalChars: int(),
	elements: arr(PageElement),
	elementsTruncated: bool(),
	structure: opt(Structure),
	frames: opt(arr(Frame)),
	viewport: opt(obj({ height: int(), scrollY: int(), scrollHeight: int() })),
});
export type Snapshot = Static<typeof Snapshot>;

const InspectPart = oneOf("html", "attributes", "styles", "box");
export type InspectPart = Static<typeof InspectPart>;

export const inspectArgs = {
	ref: opt(str()),
	selector: opt(str()),
	include: opt(arr(InspectPart, { min: 1 })),
	styles: opt(arr(str({ max: 64 }), { min: 1, max: 40 })),
	maxElements: opt(int({ min: 1, max: LIMITS.inspectElementsMax })),
	maxHtml: opt(int({ min: 100, max: LIMITS.htmlMax })),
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
	selector: str({ min: 1 }),
	fields: opt(map(str({ max: 300 }))),
	ref: opt(str()),
	limit: opt(int({ min: 1, max: LIMITS.extractItemsMax })),
};
const ExtractArgs = obj(extractArgs);
export type ExtractArgs = Static<typeof ExtractArgs>;

export const Extraction = obj({
	url: str(),
	matched: int(),
	truncated: bool(),
	items: arr(obj({ ref: str(), text: opt(str()), fields: opt(map(str())) })),
});
export type Extraction = Static<typeof Extraction>;

/** In top-viewport CSS pixels. */
const Point = obj({ x: num(), y: num() });
export type Point = Static<typeof Point>;

const Spot = union([obj({ ref: str() }), Point]);
export type Spot = Static<typeof Spot>;

const Expected = union([obj({ selector: str() }), obj({ text: str({ min: 1 }) })]);
export type Expected = Static<typeof Expected>;

const start = { native: bool(), receiptId: str() };

const Performed = obj({ detail: str(), value: opt(str()) });
export type Performed = Static<typeof Performed>;

/**
 * An action performed with page events (`done`), or readied for native input (`aim`). Page events act where native input was
 * not asked for, or cannot do it: a native widget a trusted press would open out of reach (a dropdown, a date or file
 * picker), a target covered everywhere, a key it has no definition of.
 */
const outcome = <const A extends Properties>(aim: A) => union([obj({ done: Performed }), obj({ aim: obj(aim) })]);

export const pageChanges = {
	url: str(),
	title: str(),
	opened: arr(str()),
	appeared: opt(arr(PageElement)),
	appearedMore: opt(bool()),
	target: opt(PageElement),
	targetGone: opt(bool()),
	errors: opt(arr(str())),
	scrolled: opt(str()),
};
const PageChanges = obj(pageChanges);
export type PageChanges = Static<typeof PageChanges>;

const Upload = obj({ name: str(), type: str(), data: bytes({ max: MAX_FILE_BYTES }) });
export type Upload = Static<typeof Upload>;

export const Page = remote("oshawott.page", {
	version: 11,
	params: { tabId: int() },
	hostAddress: ({ tabId }) => TabHost({ tabId }),
	methods: {
		snapshot: method(SnapshotArgs, Snapshot),
		inspect: method(InspectArgs, Inspection),
		extract: method(ExtractArgs, Extraction),
		describe: method(Spot, obj({ role: str(), name: str() })),
		viewport: method(undefined, obj({ width: num(), height: num(), dpr: num() })),
		/** Until `expected` is on the page or, with `gone`, no longer is. */
		wait: method(obj({ expected: Expected, gone: bool(), timeoutMs: int({ min: 0, max: MAX_WAIT_MS }) }), obj({ ok: bool(), detail: str() })),

		click: method(obj({ at: Spot, button: MouseButton, count: ClickCount, modifiers: Modifiers, ...start }), outcome({ detail: str(), at: Point })),
		hover: method(obj({ ref: str(), ...start }), outcome({ detail: str(), at: Point })),
		/** Without `ref`, into the field that has the keyboard focus. `selectAll`: the page could not select what the text replaces. */
		type: method(obj({ ref: opt(str()), text: str(), submit: bool(), ...start }), outcome({ detail: str(), selectAll: bool() })),
		press: method(obj({ ref: opt(str()), key: str({ max: 32 }), modifiers: Modifiers, ...start }), outcome({ detail: str() })),
		drag: method(obj({ from: Spot, to: Spot, ...start }), outcome({ detail: str(), from: Point, to: Point })),
		/** With neither `ref` nor `pixels`, a screenful down. */
		scroll: method(obj({ ref: opt(str()), pixels: opt(int()), ...start }), outcome({ at: Point, deltaY: num() })),
		select: method(obj({ ref: str(), option: str(), receiptId: str() }), Performed),
		upload: method(obj({ ref: str(), files: arr(Upload, { min: 1, max: 10 }), receiptId: str() }), Performed),

		/** What the field holds after native typing, unless it is a password field; `note` is set when the page did not keep `text`. */
		field: method(obj({ ref: str(), text: str() }), obj({ value: opt(str()), note: opt(str()) })),
		/** What changed since the action with this `receiptId` began. */
		changes: method(obj({ receiptId: str(), ref: opt(str()) }), union([PageChanges, nul()])),
	},
});
