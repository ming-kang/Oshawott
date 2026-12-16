import { arr, bool, bytes, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { Described, Done, Element, pageTools as t } from "../tools/page-tools.ts";
import { MODIFIERS } from "./browser.ts";
import { MAX_FILE_BYTES } from "./chat.ts";
import { TabHost } from "./hosts.ts";

/** The tab link's parts carry page_upload's files: the file cap plus the call around them. */
export const PAGE_LINK_LIMITS = { part: 32 * 1024 * 1024, decoded: 64 * 1024 * 1024 } as const;

const receiptArgs = { receiptId: opt(str()) };

const uploadArgs = {
	ref: str(),
	files: arr(obj({ name: str(), type: str(), data: bytes({ max: MAX_FILE_BYTES }) }), { min: 1, max: 10 }),
};
const UploadArgs = obj(uploadArgs);
export type UploadArgs = Static<typeof UploadArgs>;

/** A pointer, key, wheel or field action: its tool's arguments, and whether the browser's own input may perform it. */
export const ActArgs = obj({
	action: oneOf("click", "hover", "type", "press", "drag", "select", "scroll"),
	native: opt(bool()),
	ref: opt(str()),
	x: opt(num()),
	y: opt(num()),
	toRef: opt(str()),
	toX: opt(num()),
	toY: opt(num()),
	button: opt(oneOf("left", "right", "middle")),
	count: opt(int({ min: 1, max: 3 })),
	modifiers: opt(arr(oneOf(...MODIFIERS), { max: MODIFIERS.length })),
	key: opt(str({ max: 32 })),
	text: opt(str()),
	submit: opt(bool()),
	option: opt(str()),
	pixels: opt(int()),
	...receiptArgs,
});
export type ActArgs = Static<typeof ActArgs>;

/** A native action, ready: the point to press (and `to`, a drag's drop point) in top-viewport CSS pixels, and the result's `detail`. */
export const Aimed = obj({
	x: opt(num()),
	y: opt(num()),
	toX: opt(num()),
	toY: opt(num()),
	detail: opt(str()),
	/** page_type: a password field, whose value is never read back. */
	secret: opt(bool()),
	/** page_type: the focused field is inside another site's frame, out of reach: keys select its content, and nothing reads it back. */
	frame: opt(bool()),
	/** page_scroll: how far to turn the wheel at the point, in CSS pixels (positive: down). */
	wheel: opt(num()),
});
export type Aimed = Static<typeof Aimed>;

/**
 * What `act` did: readied the action for native input (`aimed`), or performed it with page events (`done`) — where native
 * input was not asked for, or cannot do it: a native widget a trusted press would open out of reach (a dropdown, a date
 * or file picker), a target covered everywhere, a `<select>`'s choice, a key it has no definition of.
 */
export const Acted = obj({ aimed: opt(Aimed), done: opt(Done) });
export type Acted = Static<typeof Acted>;

const methods = {
	page_snapshot: method(obj(t.page_snapshot.args), t.page_snapshot.result),
	page_inspect: method(obj(t.page_inspect.args), t.page_inspect.result),
	page_extract: method(obj(t.page_extract.args), t.page_extract.result),
	page_wait: method(obj(t.page_wait.args), t.page_wait.result),
	/** Not a tool: names the element an action targets — by ref, or at a viewport point — so a confirmation can say what it is. */
	describe: method(obj({ ref: opt(str()), x: opt(num()), y: opt(num()) }), Described),
	/** Not a tool: what the page did during an action — where it is, what it opened, what appeared, what the target became. */
	settled: method(obj({ receiptId: str(), ref: opt(str()) }), union([obj({
		url: str(),
		title: str(),
		opened: arr(str()),
		appeared: arr(Element),
		appearedMore: bool(),
		target: opt(Element),
		targetGone: opt(bool()),
		errors: opt(arr(str())),
		scrolled: opt(str()),
	}), nul()])),
	/** Not a tool: viewport metrics for page_screenshot's CSS-pixel regions. */
	viewport: method(undefined, obj({ width: num(), height: num(), dpr: num() })),
	/**
	 * Not a tool: the action tools' page half. Records the receipt's baseline, finds and readies the target — scrolls,
	 * focuses, selects a field's text — then hands it to native input or acts with page events.
	 */
	act: method(ActArgs, Acted),
	/** Not a tool: the value page_type left in the field, and a note when the page did not keep `text`. */
	field: method(obj({ ref: str(), text: str() }), obj({ value: opt(str()), note: opt(str()) })),
	/** Not a tool: page_upload's files, which a page tool's JSON args could not carry. */
	upload: method(obj({ ...uploadArgs, ...receiptArgs }), Done),
};

export const Page = remote("oshawott.page", {
	version: 10,
	params: { tabId: int() },
	hostAddress: ({ tabId }) => TabHost({ tabId }),
	methods,
});
