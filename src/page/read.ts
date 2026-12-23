import type { ExtractArgs, Extraction, InspectArgs, InspectedElement, Inspection, InspectPart, Outline, OutlineArgs, Spot } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { framePath } from "../lib/frame-path.ts";
import { clip, cut, squash, take } from "../lib/text.ts";
import { hitAt } from "./aim.ts";
import { controlsOf, indented, lineText, outline } from "./outline.ts";
import { actedOn, element, matching, nameOf, onscreen, own, pageElement, ref, roleOf, tagOf, textOf, topRect, visible } from "./tree.ts";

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

/** Selectors do not reach inside `<template>` contents. */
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
		const computed = own(target).getComputedStyle(target);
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

export function inspect(args: InspectArgs): Inspection {
	const found = target(args);
	const include = new Set<InspectPart>(args.include ?? ["html", "attributes", "styles", "box"]);
	const [shown, more] = take(found, args.maxElements ?? LIMITS.inspectElements);
	const elements = shown.map((each) => inspectOne(each, include, args.styles ?? DEFAULT_STYLES, args.maxHtml ?? LIMITS.html));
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

export function extract({ selector, fields, ref: scope, limit }: ExtractArgs): Extraction {
	const named = fields === undefined ? undefined : Object.entries(fields);
	if (named && named.length > LIMITS.extractFields) throw new Error(`Pass at most ${LIMITS.extractFields} fields.`);
	const root = scope === undefined ? document : element(scope);
	let found: Element[];
	try {
		found = [...root.querySelectorAll(selector)];
	} catch {
		throw new Error(`Invalid CSS selector: ${selector}`);
	}
	const shown = found.filter(visible);
	const max = limit ?? LIMITS.extractItems;
	let truncated = shown.length > max;
	let budget = LIMITS.extractChars;
	const bounded = (text: string) => {
		truncated ||= text.length > LIMITS.extractValue;
		const value = clip(text, LIMITS.extractValue);
		budget -= value.length;
		return value;
	};
	const items: Extraction["items"] = [];
	for (const item of shown.slice(0, max)) {
		if (budget <= 0) {
			truncated = true;
			break;
		}
		if (!named) {
			items.push({ ref: ref(item), text: bounded(squash(textOf(item))) });
			continue;
		}
		const values: Record<string, string> = {};
		for (const [name, field] of named) {
			const value = fieldOf(item, field);
			if (value !== undefined) values[name] = bounded(value);
		}
		items.push({ ref: ref(item), fields: values });
	}
	return { url: clip(location.href, LIMITS.url), matched: shown.length, truncated, items };
}

export function describe(spot: Spot) {
	const target = "ref" in spot ? actedOn(spot.ref) : hitAt(spot).element;
	return { role: roleOf(target), name: nameOf(target) };
}

export function viewport() {
	return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
}
