import type { JsonValue } from "@earendil-works/chord/json";
import { defineTool } from "@earendil-works/pi-durable";
import { bool, int, obj, opt, type Schema, str } from "@earendil-works/pi-schema";
import { type ExtractArgs, extractArgs, Extraction, type InspectArgs, inspectArgs, type InspectedElement, Inspection, MAX_SCROLL_MS, type OutlineArgs, Snapshot } from "../../contracts/page.ts";
import { LIMITS } from "../../contracts/page-limits.ts";
import { TOOL_PREVIEW_CHARS, type ToolDetails } from "../../contracts/tool-details.ts";
import { clip, sized } from "../../lib/text.ts";
import { BrowserCall, type BrowserToolsOptions, prepared, reply, requirePage } from "./call.ts";
import { framesAt, inPage, outlineOf } from "./frames.ts";
import { elementOf, tabId } from "./params.ts";
import { renderInspect, renderSnapshot } from "./render.ts";
import { MAX_SNAPSHOT_CHARS, SNAPSHOT_CHARS, snapshotOf, type SnapshotWindow } from "./snapshot.ts";

interface ReadTool<Args, Result> {
	readonly name: string;
	readonly description: string;
	readonly parameters: Schema<Args & { tabId?: number }>;
	readonly result: Schema<Result>;
	prepare?(args: object): object;
	readonly callers?: readonly ("model" | "tools")[];
	read(call: BrowserCall, tabId: number, args: Args): Promise<Result>;
	render(result: Result): string;
	details(result: Result): ToolDetails;
}

function readTool<Args, Result>(options: BrowserToolsOptions, { name, description, parameters, prepare, result, callers, read, render, details }: ReadTool<Args, Result>) {
	return defineTool({
		name, description, parameters,
		structuredOutputSchema: result,
		replay: "safe",
		...(prepare ? { prepareArguments: prepared(prepare) } : {}),
		...(callers ? { callers } : {}),
		execute: async (given, api, context) => {
			const { tabId: named, ...args } = given;
			const call = new BrowserCall(options, api, context);
			const { tab, note } = await call.locate(named);
			requirePage(tab);
			const found = await read(call, tab.tabId, args as Args);
			return { output: reply(note, render(found)), structuredOutput: found as JsonValue, details: details(found) };
		},
	});
}

function snapshotDetails({ url, title, text, elements }: Snapshot): ToolDetails {
	const firstButtonRef = elements.find(({ role }) => role === "button")?.ref;
	return {
		kind: "page_snapshot", url, title, text: text.slice(0, TOOL_PREVIEW_CHARS), elementCount: elements.length,
		...(firstButtonRef === undefined ? {} : { firstButtonRef }),
	};
}

function inspectDetails({ elements, ...found }: Inspection): ToolDetails {
	const sectionLimit = Math.floor(TOOL_PREVIEW_CHARS / (3 * Math.max(1, elements.length)));
	let previewTruncated = false;
	const preview = (fields: Record<string, string>) => {
		let remaining = sectionLimit;
		return Object.fromEntries(Object.entries(fields).filter(([key, value]) => {
			const size = key.length + value.length;
			if (size > remaining) {
				previewTruncated = true;
				return false;
			}
			remaining -= size;
			return true;
		}));
	};
	const previews = elements.map(({ html, styles, attributes, ...element }): InspectedElement => {
		previewTruncated ||= html !== undefined && html.length > sectionLimit;
		return {
			...element,
			...(styles ? { styles: preview(styles) } : {}),
			...(attributes ? { attributes: preview(attributes) } : {}),
			...(html === undefined ? {} : { html: clip(html, sectionLimit) }),
		};
	});
	return { kind: "page_inspect", ...found, elements: previews, ...(previewTruncated ? { previewTruncated: true } : {}) };
}

export const pageReads = (options: BrowserToolsOptions) => [
	readTool<OutlineArgs & SnapshotWindow, Snapshot>(options, {
		name: "page_snapshot",
		description:
			"Read the page as an outline in reading order: its text, headings, lists, table rows (`a | b`) and regions, with " +
			"what there is to act on in place, as `button \"Add to cart\" [b12]`, where b12 is its ref. It reaches into page " +
			"components and frames; a `frame` line with nothing below it stands for one that could not be read.",
		parameters: obj({
			ref: opt(str({ description: "Read only this element." })),
			selector: opt(str({ description: "Read only the first match of this CSS selector in the top document." })),
			find: opt(str({ minLength: 1, description: "Keep only the lines that contain this text, with those around them." })),
			links: opt(bool({ description: "Say where links lead." })),
			textOffset: opt(int({ minimum: 0, description: "Where to go on in an outline that was cut." })),
			maxChars: opt(int({ description: `Default ${SNAPSHOT_CHARS}, at most ${MAX_SNAPSHOT_CHARS}.` })),
			tabId,
		}),
		prepare: ({ structure: _dropped, ...args }: { structure?: unknown }) => args,
		result: Snapshot,
		read: async (call, tabId, { ref, selector, links, ...window }) => snapshotOf(await outlineOf(call, tabId, { ref, selector, links }), window),
		render: renderSnapshot,
		details: snapshotDetails,
	}),
	readTool<InspectArgs, Inspection>(options, {
		name: "page_inspect",
		description:
			"Read the HTML, attributes, computed styles and box, in viewport CSS pixels, of elements, each with its ref. " +
			"A selector that matches nothing returns matched: 0 and an empty elements list, not an error; pass ref with selector " +
			"to search only inside that element.",
		parameters: obj({ ...inspectArgs, tabId }),
		result: Inspection,
		prepare: (args) => {
			const { ref, selector } = args as { ref?: unknown; selector?: unknown };
			const has = (value: unknown) => typeof value === "string" && value !== "";
			if (!has(ref) && !has(selector)) throw new Error("page_inspect needs a ref or a selector: pass a ref from page_snapshot, or a CSS selector.");
			return args as object;
		},
		read: async (call, tabId, args) => {
			const frames = await framesAt(call, tabId, elementOf(args.ref));
			return inPage(call, tabId, frames, await call.read({ tabId, frameId: frames[0].frameId }, (page, context) => page.inspect(args, context)));
		},
		render: (found) => renderInspect(found) + (found.matched === 0
			? "\n\nNothing matched this selector. If the content may still be loading, page_wait for it; otherwise check the selector against page_snapshot, or pass a ref to search inside."
			: ""),
		details: inspectDetails,
	}),
	readTool<ExtractArgs, Extraction>(options, {
		name: "page_extract",
		description:
			"Read repeated items — results, cards, rows, comments — as records, each with a ref for the other page tools. " +
			"Only visible items count, and none is an empty list, not an error. With `scroll` it goes through a feed or a long list by " +
			"itself: no need for a loop of page_scroll and page_wait.",
		parameters: obj({ ...extractArgs, tabId }),
		result: Extraction,
		callers: ["tools"],
		read: async (call, tabId, args) => {
			const [{ frameId }] = await framesAt(call, tabId, elementOf(args.ref));
			return call.read({ tabId, frameId }, (page, context) => page.extract(args, context), sized(args.scroll, 0, 1) * MAX_SCROLL_MS);
		},
		render: ({ items, matched, truncated, url }) => `Extracted ${items.length} of ${matched} items from ${url}${truncated ? " (truncated)" : ""}.`,
		details: ({ items, matched, truncated, url }) => ({ kind: "page_extract", url, matched, count: items.length, ...(truncated ? { truncated: true } : {}) }),
	}),
];
