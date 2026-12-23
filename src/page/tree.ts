import type { PageElement } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { clip, squash } from "../lib/text.ts";
import { RefTable } from "./refs.ts";

declare global {
	/** Set before this script runs: what tells this document's refs apart from any other's. */
	var __oshawottRefs: string | undefined;
}

export const EDITABLE = "[contenteditable=''], [contenteditable=true], [contenteditable=plaintext-only]";
export const CAPTIONED = new Set(["submit", "button", "reset"]);
/** What `<input>` types are to the user; the others keep their type, which says what they take. */
const INPUT_ROLES: Record<string, string> = {
	text: "textbox", search: "textbox", email: "textbox", tel: "textbox", url: "textbox",
	checkbox: "checkbox", radio: "radio", range: "slider", submit: "button", button: "button", reset: "button", image: "button",
};
/** Their text is what they hold, not what they are called. */
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

const refs = new RefTable<Element>(globalThis.__oshawottRefs ?? "a");
export const ref = (target: Element) => refs.show(target, label(target));
/** The element of a ref, whatever became of it: for reading. */
export const element = (name: string) => refs.resolve(name);
/** The element of a ref to act on, which must still be what it was shown as. */
export const actedOn = (name: string) => refs.confirm(name, label);
export const peek = (name: string) => refs.peek(name);

/** Frame contents come from another realm, so `instanceof` globals fail on them. */
export const own = (element: Element): Window & typeof globalThis => (element.ownerDocument?.defaultView ?? window) as Window & typeof globalThis;
export const isHtml = (element: Element): element is HTMLElement => element instanceof own(element).HTMLElement;
export const isInput = (element: Element): element is HTMLInputElement => element.localName === "input" && isHtml(element);
export const isSelect = (element: Element): element is HTMLSelectElement => element.localName === "select" && isHtml(element);
export const isTextArea = (element: Element): element is HTMLTextAreaElement => element.localName === "textarea" && isHtml(element);
export const isAnchor = (element: Element): element is HTMLAnchorElement => element.localName === "a" && isHtml(element);
export const isButton = (element: Element): element is HTMLButtonElement => element.localName === "button" && isHtml(element);
export const isTable = (element: Element): element is HTMLTableElement => element.localName === "table" && isHtml(element);

export function visible(element: Element): boolean {
	const rect = element.getBoundingClientRect();
	if (rect.width === 0 && rect.height === 0) return false;
	const style = own(element).getComputedStyle(element);
	return style.visibility !== "hidden" && style.display !== "none";
}

export const inputType = (element: Element) => isInput(element) ? element.type : undefined;

const isField = (element: Element) => isSelect(element) || isTextArea(element) || isInput(element)
	|| element.matches(EDITABLE) || FIELD_ROLES.has(element.getAttribute("role") ?? "");

const attributeOf = (element: Element, name: string) => squash(element.getAttribute(name) ?? "");

function labelledBy(element: Element): string {
	// Label ids live in the element's own tree: its shadow root or document, not the top one.
	const root = element.getRootNode() as Document | ShadowRoot;
	return squash(attributeOf(element, "aria-labelledby").split(" ").map((id) => id && root.getElementById?.(id)?.textContent || "").join(" "));
}

function captionOf(element: Element): string {
	const around = element.closest("label");
	// `labels` searches the whole document each time, and only an id lets a label elsewhere name the element.
	const label = around?.control === element ? around : element.id ? (element as HTMLInputElement).labels?.[0] : undefined;
	if (!label) return "";
	// A label around a dropdown would add its options to its name.
	const beside = [...label.childNodes].filter((node) => !node.contains(element)).map((node) => node.textContent).join(" ");
	return squash(beside) || squash(label.textContent ?? "");
}

/** What the page put into the slots of a component. */
const slottedIn = (element: Element) =>
	[...element.querySelectorAll("slot")].flatMap((slot) => slot.assignedNodes({ flatten: true })).map((node) => node.textContent).join(" ");

const contentsOf = (element: Element) => squash(textOf(element)) || squash(element.textContent ?? "") || squash(slottedIn(element))
	|| squash(element.querySelector("img[alt]")?.getAttribute("alt") ?? "");

/** The name its author gave it, apart from its contents. */
export const givenName = (element: Element) => clip(attributeOf(element, "aria-label") || labelledBy(element), LIMITS.name);

export function nameOf(element: Element): string {
	const type = inputType(element);
	const name = givenName(element)
		|| captionOf(element)
		|| (type !== undefined && CAPTIONED.has(type) ? squash((element as HTMLInputElement).value) : "")
		|| attributeOf(element, "placeholder") || attributeOf(element, "alt")
		|| (isField(element) ? "" : contentsOf(element))
		|| attributeOf(element, "title") || attributeOf(element, "name");
	return clip(name, LIMITS.name);
}

export const label = (target: Element) => `${roleOf(target)} "${nameOf(target)}"`;

export const isDisabled = (element: Element) => element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";

const ariaFlag = (element: Element, name: string) => {
	const value = element.getAttribute(name);
	return value === "true" ? true : value === "false" ? false : undefined;
};

function stateOf(element: Element) {
	const type = inputType(element);
	const typed = isTextArea(element)
		|| (type !== undefined && type !== "password" && type !== "checkbox" && type !== "radio" && !CAPTIONED.has(type));
	const value = squash((isSelect(element) ? element.selectedOptions[0]?.text : typed ? (element as HTMLInputElement).value
		: type === undefined && isField(element) ? textOf(element) : "") ?? "");
	// A label stands in for the box it draws in place of the browser's own.
	const box = element.localName === "label" ? (element as HTMLLabelElement).control ?? element : element;
	const boxed = inputType(box);
	const checked = boxed === "checkbox" || boxed === "radio"
		? (box as HTMLInputElement).checked : ariaFlag(element, "aria-checked") ?? ariaFlag(element, "aria-selected");
	const details = element.localName === "summary" && element.parentElement?.localName === "details" ? element.parentElement as HTMLDetailsElement : undefined;
	const expanded = details?.open ?? ariaFlag(element, "aria-expanded");
	const href = isAnchor(element) ? element.href : "";
	return {
		...(value ? { value: clip(value, LIMITS.name) } : {}),
		...(checked !== undefined ? { checked } : {}),
		...(isDisabled(element) ? { disabled: true } : {}),
		...(expanded !== undefined ? { expanded } : {}),
		...(href ? { href: clip(href, LIMITS.href) } : {}),
	};
}

export function roleOf(element: Element): string {
	const explicit = element.getAttribute("role");
	if (explicit) return clip(explicit, LIMITS.name);
	const tag = element.tagName.toLowerCase();
	if (tag === "a") return "link";
	if (isInput(element)) return INPUT_ROLES[element.type] ?? `input:${element.type}`;
	if (tag === "textarea" || element.matches(EDITABLE)) return "textbox";
	return clip(tag, LIMITS.name);
}

export const tagOf = (element: Element) => clip(element.tagName.toLowerCase(), LIMITS.name);

export const textOf = (element: Element) => (isHtml(element) ? element.innerText : element.textContent) ?? "";

export const HIGHLIGHT_TAG = "oshawott-highlight";

/** The elements the DOM lets host a shadow root, besides custom elements. */
const SHADOW_HOSTS = new Set(["article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "main", "nav", "p", "section", "span"]);

// A content script reaches closed shadow roots only through these extension-only accessors, each a costly call
// on a full scan, so elements that cannot host a root skip them.
export function shadowOf(element: Element): ShadowRoot | null {
	if (element.shadowRoot) return element.shadowRoot;
	if (!element.localName.includes("-") && !SHADOW_HOSTS.has(element.localName)) return null;
	try {
		const root = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?: (host: Element) => ShadowRoot } } })
			.chrome?.dom?.openOrClosedShadowRoot?.(element);
		if (root) return root;
	} catch {}
	// Firefox's accessor is a property (a method on some versions), exposed to content scripts only.
	try {
		const accessor = (element as { openOrClosedShadowRoot?: unknown }).openOrClosedShadowRoot;
		const root = typeof accessor === "function" ? accessor.call(element) : accessor;
		if (root) return root as ShadowRoot;
	} catch {}
	return null;
}

export function frameDoc(element: Element): Document | null {
	if (element.localName !== "iframe" && element.localName !== "frame") return null;
	try {
		return (element as HTMLIFrameElement).contentDocument ?? null;
	} catch {
		return null;
	}
}

export function focusedElement(): Element | null {
	let active = document.activeElement;
	for (;;) {
		if (!active) return null;
		const inner = shadowOf(active)?.activeElement ?? frameDoc(active)?.activeElement;
		if (!inner || inner === active || inner === inner.ownerDocument.body) return active;
		active = inner;
	}
}

export const foreignFrame = (element: Element) => (element.localName === "iframe" || element.localName === "frame") && frameDoc(element) === null;

/**
 * `checkVisibility` answers box existence from layout without a computed style; it is also false for
 * `display: contents` and `content-visibility` skipping.
 */
function displayNone(element: Element): boolean {
	const check = (element as { checkVisibility?: () => boolean }).checkVisibility;
	if (check === undefined || check.call(element)) return false;
	return own(element).getComputedStyle(element).display === "none";
}

export function* deep(root: Element): Generator<Element> {
	const stack = [root];
	for (let next = stack.pop(); next; next = stack.pop()) {
		if (next.localName === HIGHLIGHT_TAG) continue;
		yield next;
		if (displayNone(next)) continue;
		const frame = frameDoc(next)?.documentElement;
		if (frame) stack.push(frame);
		for (let child = next.lastElementChild; child; child = child.previousElementSibling) stack.push(child);
		const shadow = shadowOf(next);
		for (let child = shadow?.lastElementChild; child; child = child.previousElementSibling) stack.push(child);
	}
}

export function* deepMatching(root: Element, selector: string): Generator<Element> {
	for (const candidate of deep(root)) if (candidate.matches(selector)) yield candidate;
}

export const parentOf = (element: Element): Element | null => {
	if (element.parentElement) return element.parentElement;
	const root = element.getRootNode();
	return (root as ShadowRoot).host ?? (root as Document).defaultView?.frameElement ?? null;
};

export function topRect(element: Element) {
	let { left, right, top, bottom } = element.getBoundingClientRect();
	for (let win: Window | null = element.ownerDocument?.defaultView; win?.frameElement; win = win.parent) {
		const frame = win.frameElement;
		const box = frame.getBoundingClientRect();
		left += box.left + frame.clientLeft;
		right += box.left + frame.clientLeft;
		top += box.top + frame.clientTop;
		bottom += box.top + frame.clientTop;
	}
	return { x: left, y: top, width: right - left, height: bottom - top };
}

export const onscreen = (box: { x: number; y: number; width: number; height: number }) =>
	box.x + box.width > 0 && box.y + box.height > 0 && box.x < innerWidth && box.y < innerHeight;

export const described = (element: Element): Omit<PageElement, "ref"> => ({ role: roleOf(element), name: nameOf(element), ...stateOf(element) });

export function pageElement(element: Element): PageElement {
	return { ref: ref(element), ...described(element), ...(onscreen(topRect(element)) ? {} : { offscreen: true }) };
}

export function matching(selector: string): Element[] {
	try {
		return [...document.querySelectorAll(selector)];
	} catch {
		throw new Error(`Invalid CSS selector: ${selector}`);
	}
}

export function atPoint(x: number, y: number): { element: Element; localX: number; localY: number } | null {
	let scope: Document | ShadowRoot = document;
	let localX = x;
	let localY = y;
	for (let depth = 0; depth < 20; depth++) {
		let hit = scope.elementFromPoint(localX, localY);
		if (hit?.localName === "slot") hit = (hit as HTMLSlotElement).assignedElements({ flatten: true })[0] ?? hit;
		if (!hit || hit.localName === HIGHLIGHT_TAG) return null;
		const shadow = shadowOf(hit);
		if (shadow && typeof shadow.elementFromPoint === "function") {
			const inner = shadow.elementFromPoint(localX, localY);
			if (inner !== null && inner !== hit) {
				scope = shadow;
				continue;
			}
		}
		const frame = frameDoc(hit);
		if (frame) {
			const box = hit.getBoundingClientRect();
			localX -= box.left + hit.clientLeft;
			localY -= box.top + hit.clientTop;
			scope = frame;
			continue;
		}
		return { element: hit, localX, localY };
	}
	return null;
}
