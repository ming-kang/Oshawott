import type { ExtractArgs, Extraction, InspectArgs, InspectedElement, Inspection, InspectPart, Outline, OutlineArgs, Spot } from "../contracts/page.ts";
import { MAX_SCROLL_MS } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { framePath } from "../lib/frame-path.ts";
import { clip, cut, sized, squash, take } from "../lib/text.ts";
import { sleep } from "../lib/time.ts";
import { hitAt } from "./aim.ts";
import { controlsOf, indented, lineText, outline } from "./outline.ts";
import { scrollPast } from "./scroll.ts";
import { actedOn, element, matching, nameOf, onscreen, realmOf, pageElement, ref, roleOf, tagOf, textOf, topRect, visible } from "./tree.ts";

const DEFAULT_STYLES = [
	"display", "visibility", "opacity", "position", "z-index", "width", "height", "margin", "padding", "overflow",
	"color", "background-color", "font-size", "font-weight", "pointer-events", "cursor",
];
const REDACTED = "[redacted]";

function target({ ref: name, selector }: { ref?: string; selector?: string }, fallback?: Element): Element[] {
	if (name !== undefined && selector !== undefined) throw new Error("Pass either ref or selector, not both.");
	if (name !== undefined) return [element(name)];
	if (selector !== undefined) {
		const found = matching(selector);
		if (!found.length) throw new Error(`No element matches ${selector}.`);
		return found;
	}
	if (!fallback) throw new Error("Pass a ref or a selector.");
	return [fallback];
}

export function outlineOf({ links, ...scope }: OutlineArgs): Outline {
	const body = document.body ?? document.documentElement;
	const [root = body] = target(scope, body);
	const { lines, truncated } = outline(root);
	const [elements, more] = take(lines.flatMap(controlsOf), LIMITS.outlineElements);
	return {
		url: clip(location.href, LIMITS.url),
		title: clip(document.title, LIMITS.title),
		viewport: { height: innerHeight, scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight },
		lines: lines.map((line) => indented(line.depth, lineText(line, links))),
		elements: elements.map(pageElement),
		frames: lines.flatMap(({ frame }, line) => (frame?.contentWindow ? [{ line, path: framePath(frame.contentWindow) }] : [])),
		truncated: truncated || more,
	};
}

const isPassword = (element: Element) => element.tagName === "INPUT" && element.getAttribute("type")?.trim().toLowerCase() === "password";

const templateContent = (element: Element) => element.tagName === "TEMPLATE" ? (element as HTMLTemplateElement).content.children : [];

function* everyElement(root: Element): Generator<Element> {
	for (const each of [root, ...root.querySelectorAll("*")]) {
		yield each;
		for (const nested of templateContent(each)) yield* everyElement(nested);
	}
}

function htmlOf(element: Element): string {
	const hasPassword = (root: Element) => {
		for (const each of everyElement(root)) if (isPassword(each) && each.hasAttribute("value")) return true;
		return false;
	};
	if (!hasPassword(element)) return element.outerHTML;
	const copy = element.cloneNode(true) as Element;
	for (const each of everyElement(copy)) if (isPassword(each) && each.hasAttribute("value")) each.setAttribute("value", REDACTED);
	return copy.outerHTML;
}

function inspectOne(target: Element, include: ReadonlySet<InspectPart>, styles: readonly string[], maxHtml: number) {
	let truncated = false;
	const result: InspectedElement = {
		ref: ref(target),
		tag: tagOf(target),
		visible: visible(target),
		truncated: false,
	};
	if (include.has("attributes")) {
		const named = [...target.attributes].filter(({ name }) => name.length <= LIMITS.attributeName);
		const [attributes, more] = take(named, LIMITS.attributes);
		truncated ||= more || named.length < target.attributes.length;
		result.attributes = Object.fromEntries(attributes.map(({ name, value }) => {
			if (name === "value" && isPassword(target)) return [name, REDACTED];
			truncated ||= value.length > LIMITS.attributeValue;
			return [name, clip(value, LIMITS.attributeValue)];
		}));
	}
	if (include.has("box")) {
		const box = topRect(target);
		const round = (n: number) => Math.round(n * 10) / 10;
		result.box = {
			x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height),
			inViewport: onscreen(box) && (box.width > 0 || box.height > 0),
		};
	}
	if (include.has("styles")) {
		const computed = realmOf(target).getComputedStyle(target);
		result.styles = Object.fromEntries(styles.map((name) => [name, clip(computed.getPropertyValue(name), LIMITS.attributeValue)]));
	}
	if (include.has("html")) {
		const [html, clipped] = cut(htmlOf(target), maxHtml);
		truncated ||= clipped;
		result.html = html;
	}
	result.truncated = truncated;
	return result;
}

function inspectTargets({ ref: name, selector }: InspectArgs): Element[] {
	const hasRef = name !== undefined && name !== "";
	const hasSelector = selector !== undefined && selector !== "";
	if (hasRef) {
		const root = element(name);
		return hasSelector ? matching(selector, root) : [root];
	}
	if (hasSelector) return matching(selector);
	throw new Error("Pass a ref or a selector.");
}

export function inspect(args: InspectArgs): Inspection {
	const found = inspectTargets(args);
	const include = new Set<InspectPart>(args.include ?? ["html", "attributes", "styles", "box"]);
	const [shown, more] = take(found, sized(args.maxElements, LIMITS.inspectElements, LIMITS.inspectElementsMax));
	const elements = shown.map((each) => inspectOne(each, include, args.styles ?? DEFAULT_STYLES, sized(args.maxHtml, LIMITS.html, LIMITS.htmlMax)));
	return { url: clip(location.href, LIMITS.url), matched: found.length, truncated: more || elements.some((each) => each.truncated), elements };
}

const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "poster", "cite", "data"]);
const FIELD = /^(.*?)@([\w:-]+)$/s;

function fieldOf(item: Element, field: string): string | undefined {
	const [, selector = field, attribute] = FIELD.exec(field) ?? [];
	let found: Element | null;
	try {
		found = selector.trim() ? item.querySelector(selector) : item;
	} catch {
		throw new Error(`Invalid CSS selector in a field: ${selector}`);
	}
	if (!found) return undefined;
	if (attribute === undefined) return squash(textOf(found));
	const name = attribute.toLowerCase();
	if (name === "value" && "value" in found) return isPassword(found) ? undefined : String(found.value);
	const raw = found.getAttribute(name);
	if (raw === null || !URL_ATTRIBUTES.has(name)) return raw ?? undefined;
	try {
		return new URL(raw, found.baseURI).href;
	} catch {
		return raw;
	}
}

const LOAD_STEP_MS = 100;
const NEW_ITEMS_MS = 500;
const LOAD_AT_BOTTOM_MS = 3_000;

export async function extract({ selector, fields, ref: scope, limit, scroll, key }: ExtractArgs): Promise<Extraction> {
	const named = fields === undefined ? undefined : Object.entries(fields);
	if (named && named.length > LIMITS.extractFields) throw new Error(`Pass at most ${LIMITS.extractFields} fields.`);
	if (key !== undefined && !(fields && Object.hasOwn(fields, key))) throw new Error("`key` must be the name of one of the fields.");
	const root = scope === undefined ? document : element(scope);
	const matched = () => {
		try {
			return [...root.querySelectorAll(selector)].filter(visible);
		} catch {
			throw new Error(`Invalid CSS selector: ${selector}`);
		}
	};
	const max = sized(limit, LIMITS.extractItems, LIMITS.extractItemsMax);
	let truncated = false;
	let budget = LIMITS.extractChars;
	const bounded = (text: string) => {
		truncated ||= text.length > LIMITS.extractValue;
		return clip(text, LIMITS.extractValue);
	};
	const read = (item: Element): Extraction["items"][number] => {
		if (!named) return { ref: ref(item), text: bounded(squash(textOf(item))) };
		const values: Record<string, string> = {};
		for (const [name, field] of named) {
			const value = fieldOf(item, field);
			if (value !== undefined) values[name] = bounded(value);
		}
		return { ref: ref(item), fields: values };
	};
	const items: Extraction["items"] = [];
	const places = new Map<string, number>();
	let full = false;
	const collect = (shown: readonly Element[]) => {
		const before = items.length;
		const alikeInThisLook = new Map<string, number>();
		for (const each of shown) {
			if (full) break;
			const item = read(each);
			const identity = key === undefined ? undefined : item.fields?.[key];
			const content = JSON.stringify(identity ?? item.fields ?? item.text);
			const nth = identity === undefined ? (alikeInThisLook.get(content) ?? 0) : 0;
			alikeInThisLook.set(content, nth + 1);
			const id = `${nth}:${content}`;
			const place = places.get(id);
			if (place !== undefined) items[place] = item.fields ? { ref: item.ref, fields: { ...items[place]!.fields, ...item.fields } } : item;
			else if (items.length >= max || budget <= 0) full = truncated = true;
			else {
				places.set(id, items.push(item) - 1);
				budget -= Object.values(item.fields ?? { text: item.text ?? "" }).reduce((sum, value) => sum + value.length, 0);
			}
		}
		return items.length > before;
	};

	let shown = matched();
	collect(shown);
	const screens = sized(scroll, 0, LIMITS.extractScreens);
	const url = clip(location.href, LIMITS.url);
	if (!screens) return { url, matched: shown.length, truncated, items };

	const deadline = Date.now() + MAX_SCROLL_MS;
	let ended = false;
	for (let screen = 0; screen < screens && !full && !ended && Date.now() < deadline; screen++) {
		const last = shown.at(-1);
		const moved = scrollPast(last ?? (root instanceof Element ? root : document.documentElement));
		const until = Date.now() + (moved ? NEW_ITEMS_MS : LOAD_AT_BOTTOM_MS);
		let more = false;
		for (;;) {
			shown = matched();
			more = collect(shown);
			if (more || Date.now() >= until) break;
			await sleep(LOAD_STEP_MS);
		}
		// A page may load only what it sees drawn, which in a hidden tab is nothing: its bottom proves nothing.
		ended = !moved && !more && !document.hidden;
		if (!moved && !more) break;
	}
	return { url, matched: items.length, truncated, items, ended };
}

export function describe(spot: Spot) {
	const target = "ref" in spot ? actedOn(spot.ref) : hitAt(spot).element;
	return { role: roleOf(target), name: nameOf(target) };
}

export function viewport() {
	return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
}
