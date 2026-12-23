import { arr, bool, bytes, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { Described, Done, Element, pageTools as t } from "../tools/page-tools.ts";
import { MODIFIERS } from "./browser.ts";
import { MAX_FILE_BYTES } from "./chat.ts";
import { TabHost } from "./hosts.ts";

export const PAGE_LINK_LIMITS = { part: 32 * 1024 * 1024, decoded: 64 * 1024 * 1024 } as const;

const receiptArgs = { receiptId: opt(str()) };

const uploadArgs = {
	ref: str(),
	files: arr(obj({ name: str(), type: str(), data: bytes({ max: MAX_FILE_BYTES }) }), { min: 1, max: 10 }),
};
const UploadArgs = obj(uploadArgs);
export type UploadArgs = Static<typeof UploadArgs>;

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

/** Points are in top-viewport CSS pixels. */
export const Aimed = obj({
	x: opt(num()),
	y: opt(num()),
	toX: opt(num()),
	toY: opt(num()),
	detail: opt(str()),
	/** page_type: a password field, whose value is never read back. */
	secret: opt(bool()),
	needsSelectAll: opt(bool()),
	/** In CSS pixels (positive: down). */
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
	describe: method(obj({ ref: opt(str()), x: opt(num()), y: opt(num()) }), Described),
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
	/** In CSS pixels. */
	viewport: method(undefined, obj({ width: num(), height: num(), dpr: num() })),
	act: method(ActArgs, Acted),
	/** `note` is set when the page did not keep `text`. */
	field: method(obj({ ref: str(), text: str() }), obj({ value: opt(str()), note: opt(str()) })),
	upload: method(obj({ ...uploadArgs, ...receiptArgs }), Done),
};

export const Page = remote("oshawott.page", {
	version: 10,
	params: { tabId: int() },
	hostAddress: ({ tabId }) => TabHost({ tabId }),
	methods,
});
