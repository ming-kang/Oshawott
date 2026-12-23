import { LIMITS } from "../contracts/page-limits.ts";
import { elementLine } from "../lib/element-line.ts";
import { clip, squash } from "../lib/text.ts";
import {
	described, EDITABLE, foreignFrame, frameDoc, givenName, HIGHLIGHT_TAG, isInput, isSelect, isTextArea, nameOf, own, ref, shadowOf, topRect, visible,
} from "./tree.ts";

const INTERACTIVE = [
	"a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary", EDITABLE, "[onclick]",
	...["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "option", "combobox", "textbox"].map((role) => `[role=${role}]`),
	"[tabindex]:not([tabindex='-1'])",
].join(", ");
const SKIPPED = new Set(["script", "style", "noscript", "template", "head", "svg", "option", "optgroup", "datalist", HIGHLIGHT_TAG]);
const REGIONS: Record<string, string> = { nav: "navigation", main: "main", aside: "complementary", dialog: "dialog", header: "banner", footer: "contentinfo" };
const REGION_ROLES = new Set([
	"navigation", "main", "complementary", "contentinfo", "banner", "search", "dialog", "alertdialog", "alert", "status",
	"menu", "listbox", "tablist", "toolbar", "radiogroup",
]);
/** A region only when it has a name. */
const NAMED_REGIONS: Record<string, string> = { form: "form", section: "region" };
const URGENT = "dialog, [role=dialog], [role=alertdialog], [role=alert], [role=status], output, [aria-live=polite], [aria-live=assertive]";
const SECTIONING = "article, aside, main, nav, section";
/** Cells with more than this many lines are a page laid out as a table, not data. */
const CELL_LINES = 3;
const MIN_FRAME_PX = 10;
const MAX_INDENT = 8;

/** An element to act on: `text` is what it shows; `open` when the lines after it, or the rest of its line, are its contents. */
interface Control {
	readonly element: Element;
	readonly text: string;
	readonly open: boolean;
}
interface Image {
	readonly image: string;
}
type Part = string | Control | Image;

export interface Line {
	readonly depth: number;
	/** What starts the line: `# ` of a heading, `- ` of a list item. */
	readonly mark: string;
	readonly parts: readonly Part[];
	/** Of a dialog, an alert or another live region. */
	readonly urgent: boolean;
	/** Its spacing is the page's, as in code. */
	readonly kept: boolean;
	/** The line stands for a frame whose document cannot be read from here. */
	readonly frame?: HTMLIFrameElement;
}

const bare = (text: string) => text.replace(/\s+|…$/g, "").toLowerCase();
/** Spacing aside, which depends on how the text was read. */
const says = (text: string, part: string) => bare(text).includes(bare(part));

function controlText({ element, text, open }: Control, name: string | undefined, links: boolean): string {
	const { href, ...all } = described(element);
	// An open control's contents follow, so what only repeats them is left out.
	const shown = open ? { ...all, name: says(text, all.name) ? "" : all.name, ...(all.value !== undefined && says(text, all.value) ? { value: undefined } : {}) } : all;
	const line = elementLine({ ...shown, ...(name === undefined ? {} : { ref: name }), ...(links && href !== undefined ? { href: shortLink(href) } : {}) });
	if (open) return `${line}:`;
	return !text || says(all.name, text) || says(all.value ?? "", text) ? line : `${line}: ${text}`;
}

function shortLink(href: string): string {
	return href.startsWith(`${location.origin}/`) ? href.slice(location.origin.length) : href;
}

/** The line's text with its controls and images, a space around each but none before the punctuation after it. */
function joined(parts: readonly Part[], control: (part: Control) => string): string {
	let line = "";
	let after = false;
	for (const part of parts) {
		const text = typeof part === "string" ? part : "image" in part ? `image ${JSON.stringify(part.image)}` : control(part);
		const spaced = after ? !/^[\s.,;:!?)\]]/.test(text) : typeof part !== "string" && line !== "" && !/[\s([“"]$/.test(line);
		line += spaced ? ` ${text}` : text;
		after = typeof part !== "string";
	}
	return line.trimEnd();
}

const plainText = (lines: readonly Line[]) =>
	squash(lines.map((line) => line.parts.map((part) => typeof part === "string" ? part : "text" in part ? ` ${part.text} ` : "").join("")).join(" "));

/** The line as a reader sees it, naming its controls. */
export function lineText(line: Line, links = false): string {
	if (line.frame) {
		const { x, y, width, height } = topRect(line.frame);
		return `${frameLabel(line.frame)} at [${Math.round(x)}, ${Math.round(y)}], ${Math.round(width)}×${Math.round(height)}`;
	}
	return line.mark + joined(line.parts, (part) => controlText(part, ref(part.element), links));
}

/** The line without its place on the page and its refs: the same for the same content. */
export function lineKey(line: Line): string {
	return line.frame ? frameLabel(line.frame) : line.mark + joined(line.parts, (part) => controlText(part, undefined, false));
}

const frameLabel = (frame: HTMLIFrameElement) => `frame ${clip((frame.src || "about:blank").split(/[?#]/)[0]!, LIMITS.name)}`;

export const controlsOf = (line: Line): Element[] => line.parts.flatMap((part) => (typeof part !== "string" && "element" in part ? [part.element] : []));

export const indented = (depth: number, text: string) => "  ".repeat(Math.min(depth, MAX_INDENT)) + text;

class Outliner {
	readonly #max: number;
	#count = 0;
	#lines: Line[] = [];
	#parts: Part[] = [];
	#mark = "";
	#urgent = false;
	/** Inside a control, where an image's words are the control's. */
	#inControl = false;
	/** The current line has text whose spacing the page keeps, such as code. */
	#kept = false;

	constructor(max: number) {
		this.#max = max;
	}

	get full() {
		return this.#count >= this.#max;
	}

	read(root: Element): Line[] {
		return this.#inside(() => this.#element(root, undefined));
	}

	/** The lines `walk` gives, kept apart from those around it. */
	#inside(walk: () => void): Line[] {
		const outer = { lines: this.#lines, parts: this.#parts, mark: this.#mark, kept: this.#kept };
		this.#lines = [];
		this.#parts = [];
		this.#mark = "";
		this.#kept = false;
		walk();
		this.#flush();
		const lines = this.#lines;
		this.#lines = outer.lines;
		this.#parts = outer.parts;
		this.#mark = outer.mark;
		this.#kept = outer.kept;
		return lines;
	}

	#flush() {
		const kept = this.#kept;
		const parts = kept ? this.#parts : tidy(this.#parts);
		const mark = this.#mark;
		this.#parts = [];
		this.#mark = "";
		this.#kept = false;
		if (parts.some((part) => typeof part !== "string" || part.trim())) this.#line({ depth: 0, mark, parts, urgent: this.#urgent, kept });
	}

	#line(line: Line) {
		if (this.full) return;
		this.#count++;
		this.#lines.push(line);
	}

	#adopt(lines: readonly Line[], deeper = 0) {
		if (!lines.length) return;
		this.#flush();
		for (const line of lines) this.#lines.push(deeper ? { ...line, depth: line.depth + deeper } : line);
	}

	/** Goes on with a single plain line's parts where the current line is; other lines come after it. */
	#continue(lines: readonly Line[]) {
		const [only] = lines;
		if (!only || lines.length > 1 || only.mark || only.frame) return this.#adopt(lines);
		this.#count--;
		this.#kept ||= only.kept;
		this.#parts.push(...only.parts);
	}

	/** `head`, then `lines` as what it holds: on its own line when they are a single plain one, else below it. */
	#under(head: Part, lines: readonly Line[]) {
		this.#flush();
		const [only] = lines;
		if (lines.length === 1 && only && !only.mark && !only.frame) {
			this.#lines.push({ ...only, parts: [head, ...(typeof head === "string" ? [" "] : []), ...only.parts] });
			return;
		}
		this.#line({ depth: 0, mark: "", parts: [head], urgent: this.#urgent, kept: false });
		this.#adopt(lines, 1);
	}

	#node(node: Node, style: CSSStyleDeclaration) {
		if (node.nodeType === Node.ELEMENT_NODE) return this.#element(node as Element, style);
		if (node.nodeType !== Node.TEXT_NODE || style.visibility !== "visible") return;
		const text = node.nodeValue ?? "";
		if (!/^(pre|break)/.test(style.whiteSpace)) {
			this.#parts.push(text.replace(/\s+/g, " "));
			return;
		}
		for (const [index, piece] of text.split("\n").entries()) {
			if (index > 0) this.#flush();
			if (!piece) continue;
			this.#parts.push(piece);
			this.#kept = true;
		}
	}

	#element(element: Element, around: CSSStyleDeclaration | undefined) {
		const tag = element.localName;
		if (this.full) return;
		if (tag === "svg" || element.getAttribute("role") === "img" || tag === "img") return this.#image(element);
		if (SKIPPED.has(tag)) return;
		const style = own(element).getComputedStyle(element);
		const { display } = style;
		const boxless = display === "contents";
		if (display === "none" || (!boxless && (element as { checkVisibility?: () => boolean }).checkVisibility?.() === false)) return;
		if (tag === "br" || tag === "hr") return this.#flush();
		if (foreignFrame(element)) return this.#foreign(element as HTMLIFrameElement);

		const besides = around !== undefined && /flex$/.test(around.display) && around.flexDirection.startsWith("row") && element.childElementCount === 0;
		const inline = boxless || besides || display.startsWith("inline");
		// An inline box is set apart from the text beside it; inline text runs on.
		const gap = () => { if (inline && display !== "inline" && !boxless) this.#parts.push(" "); };
		if (!inline) this.#flush();
		gap();
		if (this.#acts(element, style, around)) this.#control(element, style);
		else if (!this.#structure(element, style, inline)) this.#contents(element, style);
		gap();
		if (!inline) this.#flush();
	}

	/** Something to act on: by its markup, or because the pointer says so over it and there is nothing inside that is. */
	#acts(element: Element, style: CSSStyleDeclaration, around: CSSStyleDeclaration | undefined): boolean {
		if (element.localName === "body" || !visible(element)) return false;
		if (element.matches(INTERACTIVE)) return true;
		if (style.cursor !== "pointer" || around === undefined || around.cursor === "pointer" || this.#inControl) return false;
		const field = element.localName === "label" ? (element as HTMLLabelElement).control : null;
		return !(field && visible(field)) && ![...element.querySelectorAll(INTERACTIVE)].some(visible);
	}

	#control(element: Element, style: CSSStyleDeclaration) {
		const native = isInput(element) || isSelect(element) || isTextArea(element);
		const nested = this.#inControl;
		this.#inControl = true;
		const inner = native ? [] : this.#inside(() => this.#contents(element, style));
		this.#inControl = nested;
		const text = plainText(inner);
		if (isRow(element) || text.length > LIMITS.name || inner.some((line) => line.frame || controlsOf(line).length)) {
			this.#under({ element, text, open: true }, inner);
			return;
		}
		this.#count -= inner.length;
		this.#parts.push({ element, text, open: false });
	}

	/** Headings, regions, items and labels; false for an element that is just its contents. */
	#structure(element: Element, style: CSSStyleDeclaration, inline: boolean): boolean {
		const tag = element.localName;
		const role = element.getAttribute("role");
		const heading = role === "heading" ? Number(element.getAttribute("aria-level") ?? 2) : role === null ? Number(/^h([1-6])$/.exec(tag)?.[1] ?? 0) : 0;
		if (heading) {
			this.#flush();
			this.#mark = `${"#".repeat(Math.min(Math.max(heading, 1), 6))} `;
			this.#contents(element, style);
			this.#flush();
			return true;
		}
		if (tag === "label") {
			const control = (element as HTMLLabelElement).control;
			if (!control || !visible(control)) return false;
			const inner = this.#inside(() => this.#contents(element, style));
			if (says(nameOf(control), plainText(inner))) this.#parts.push(...inner.flatMap((line) => line.parts).filter((part) => typeof part !== "string"));
			else this.#continue(inner);
			return true;
		}
		if (role === "listitem" || role === "article" || (role === null && (tag === "li" || tag === "article"))) {
			const inner = this.#inside(() => this.#contents(element, style));
			const [first, ...rest] = inner;
			if (inline) this.#continue(inner);
			else if (first) {
				this.#adopt([{ ...first, mark: `- ${first.mark}` }]);
				this.#adopt(rest, 1);
			}
			return true;
		}
		const region = regionOf(element, tag, role);
		const urgent = element.matches(URGENT);
		if (region === undefined && !urgent) return false;
		const outer = this.#urgent;
		this.#urgent ||= urgent;
		const inner = this.#inside(() => this.#contents(element, style));
		if (region === undefined) this.#continue(inner);
		else if (inner.length) this.#under(`${region}:`, inner);
		this.#urgent = outer;
		return true;
	}

	#contents(element: Element, style: CSSStyleDeclaration) {
		const frame = frameDoc(element);
		if (frame) {
			if (!frame.body || !visible(element)) return;
			const title = squash(element.getAttribute("title") ?? "") || squash(frame.title) || element.getAttribute("src") || "";
			const inner = this.#inside(() => this.#element(frame.body, undefined));
			if (inner.length) this.#under(`frame ${JSON.stringify(clip(title, LIMITS.name))}:`, inner);
			return;
		}
		if (isRow(element)) return this.#row(element, style);
		if (element.localName === "details" && !(element as HTMLDetailsElement).open) {
			for (const child of element.children) if (child.localName === "summary") return this.#element(child, style);
			return;
		}
		for (const child of childrenOf(element)) this.#node(child, style);
	}

	#row(element: Element, style: CSSStyleDeclaration) {
		const cells: Line[][] = [];
		for (const child of childrenOf(element)) {
			if (child.nodeType === Node.ELEMENT_NODE && own(child as Element).getComputedStyle(child as Element).display === "none") continue;
			if (child.nodeType === Node.ELEMENT_NODE || (child.nodeValue ?? "").trim()) cells.push(this.#inside(() => this.#node(child, style)));
		}
		while (cells.length && !cells.at(-1)!.length) cells.pop();
		if (cells.some((lines) => lines.length > CELL_LINES || lines.some((line) => line.frame))) {
			for (const lines of cells) this.#adopt(lines);
			return;
		}
		for (const [index, lines] of cells.entries()) {
			if (index > 0) this.#parts.push(" | ");
			for (const [at, line] of lines.entries()) {
				this.#parts.push(...(at > 0 ? [" "] : []), ...line.parts);
				this.#kept ||= line.kept;
			}
			this.#count -= lines.length;
		}
	}

	#image(element: Element) {
		const name = givenName(element) || clip(squash(element.getAttribute("alt") ?? ""), LIMITS.name);
		if (name && visible(element)) this.#parts.push({ image: name });
	}

	#foreign(frame: HTMLIFrameElement) {
		const { width, height } = frame.getBoundingClientRect();
		if (width < MIN_FRAME_PX || height < MIN_FRAME_PX || !visible(frame)) return;
		this.#flush();
		this.#line({ depth: 0, mark: "", parts: [], urgent: this.#urgent, kept: false, frame });
	}
}

const isRow = (element: Element) => element.localName === "tr" || element.getAttribute("role") === "row";

function regionOf(element: Element, tag: string, role: string | null): string | undefined {
	const name = givenName(element);
	const page = (tag === "header" || tag === "footer") && role === null;
	const region = role !== null ? (REGION_ROLES.has(role) ? role : role === "region" && name ? role : undefined)
		: page && element.closest(SECTIONING) ? undefined : REGIONS[tag] ?? (name ? NAMED_REGIONS[tag] : undefined);
	return region && (name ? `${region} ${JSON.stringify(name)}` : region);
}

/** As drawn: a shadow root in place of its host's children, and what a slot was given in place of the slot's own. */
function childrenOf(element: Element): Iterable<Node> {
	const shadow = shadowOf(element);
	if (shadow) return shadow.childNodes;
	const given = element.localName === "slot" ? (element as HTMLSlotElement).assignedNodes({ flatten: true }) : [];
	return given.length ? given : element.childNodes;
}

/** Text as it is laid out: runs of space are one, none at either end. */
function tidy(parts: readonly Part[]): Part[] {
	const tidied: Part[] = [];
	for (const part of parts) {
		const last = tidied.at(-1);
		if (typeof part === "string" && typeof last === "string") tidied[tidied.length - 1] = last + part;
		else tidied.push(part);
	}
	return tidied.map((part, index) => {
		if (typeof part !== "string") return part;
		const text = part.replace(/\s+/g, " ");
		const started = index === 0 ? text.trimStart() : text;
		return index === tidied.length - 1 ? started.trimEnd() : started;
	}).filter((part) => part !== "");
}

/** What the subtree of `root` shows, in reading order, and whether that is all of it. */
export function outline(root: Element, max: number = LIMITS.outlineLines): { lines: Line[]; truncated: boolean } {
	const outliner = new Outliner(max);
	const lines = outliner.read(root);
	return { lines, truncated: outliner.full };
}
