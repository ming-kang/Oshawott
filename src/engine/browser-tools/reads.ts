import { defineTool } from "@earendil-works/pi-durable";
import { type ExtractArgs, extractArgs, Extraction, type InspectArgs, inspectArgs, type InspectedElement, Inspection, type OutlineArgs, Snapshot } from "../../contracts/page.ts";
import { LIMITS } from "../../contracts/page-limits.ts";
import { TOOL_PREVIEW_CHARS, type ToolDetails } from "../../contracts/tool-details.ts";
import { bool, type Context, int, obj, opt, type Schema, str } from "../../lib/chord.ts";
import { clip } from "../../lib/text.ts";
import { BrowserCall, type BrowserToolsOptions, type PageRef, reply, requirePage } from "./call.ts";
import { renderInspect, renderSnapshot } from "./render.ts";
import { snapshotOf, type SnapshotWindow } from "./snapshot.ts";

const tabId = opt(int());

interface ReadTool<Args, Result> {
	readonly name: string;
	readonly description: string;
	readonly parameters: Schema<Args & { tabId?: number }>;
	readonly result: Schema<Result>;
	/** Durable's tool `callers`: by default the model and code mode scripts. */
	readonly callers?: readonly ("model" | "tools")[];
	read(page: PageRef, args: Args, context: Context): Promise<Result>;
	render(result: Result): string;
	details(result: Result): ToolDetails;
}

function readTool<Args, Result>(options: BrowserToolsOptions, { name, description, parameters, result, callers, read, render, details }: ReadTool<Args, Result>) {
	return defineTool({
		name, description, parameters,
		structuredOutputSchema: result,
		replay: "safe",
		...(callers ? { callers } : {}),
		execute: async (given, api, context) => {
			const { tabId: named, ...args } = given;
			const call = new BrowserCall(options, api, context);
			const { tab, note } = await call.locate(named);
			requirePage(tab);
			const found = await call.read(tab.tabId, (page, context) => read(page, args as Args, context));
			return { output: reply(note, render(found)), structuredOutput: found as never, details: details(found) };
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
			"Read the page as an outline in reading order: its text, headings, lists, table rows (`a | b`) and regions, " +
			"with what can be acted on in place, as `button \"Add to cart\" [b12]`: `b12` is its ref for the other page " +
			"tools. It reaches into page components and same-origin frames; `frame` lines stand for frames from other " +
			"sites, which it does not read. `find` keeps the lines that contain a text, with the ones around them; `links` " +
			"adds where links lead; `ref` or `selector` (its first match, top document only) reads one part of the page; " +
			"`textOffset` continues a cut outline. A selector that matches nothing is an error.",
		parameters: obj({
			ref: opt(str()), selector: opt(str()), find: opt(str({ min: 1 })), links: opt(bool()),
			textOffset: opt(int({ min: 0 })), maxChars: opt(int({ min: 200, max: 200_000 })), tabId,
		}),
		result: Snapshot,
		read: async (page, { ref, selector, links, ...window }, context) => snapshotOf(await page.outline({ ref, selector, links }, context), window),
		render: renderSnapshot,
		details: snapshotDetails,
	}),
	readTool<InspectArgs, Inspection>(options, {
		name: "page_inspect",
		description:
			"Inspect elements by a `ref` from a snapshot or by a CSS `selector`: their outer HTML, attributes, " +
			"computed styles and bounding box in viewport CSS pixels (the space page_screenshot regions and " +
			"page_click coordinates use). `include` picks parts (default all); `styles` names CSS properties (default " +
			"common layout and visibility ones). Each element gets a `ref` usable by the other page tools. A selector " +
			"matches only the top document — page components and frames are reached through refs — and one that " +
			"matches nothing is an error.",
		parameters: obj({ ...inspectArgs, tabId }),
		result: Inspection,
		read: (page, args, context) => page.inspect(args, context),
		render: renderInspect,
		details: inspectDetails,
	}),
	readTool<ExtractArgs, Extraction>(options, {
		name: "page_extract",
		description:
			"Read repeated items — results, cards, rows, comments — as records, for scripts that collect them across " +
			"pages. Each visible element matching `selector` (top document; within `ref`'s subtree when given) is one " +
			"record with its own `ref` for the other page tools. `fields` names the values to read in each item: a " +
			"CSS selector whose first match gives its text (`\"\"` is the item itself), and `selector@attribute` its " +
			"attribute instead (`a@href`, `img@src` come back as absolute URLs, `input@value` as the current value). " +
			"A field nothing matches is left out of that record. Without `fields`, each record has the item's text. " +
			`\`limit\` caps the items (default ${LIMITS.extractItems}). No match is an empty list, not an error.`,
		parameters: obj({ ...extractArgs, tabId }),
		result: Extraction,
		callers: ["tools"],
		read: (page, args, context) => page.extract(args, context),
		render: ({ items, matched, truncated, url }) => `Extracted ${items.length} of ${matched} items from ${url}${truncated ? " (truncated)" : ""}.`,
		details: ({ items, matched, truncated, url }) => ({ kind: "page_extract", url, matched, count: items.length, ...(truncated ? { truncated: true } : {}) }),
	}),
];
