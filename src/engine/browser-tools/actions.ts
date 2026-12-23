import { getOrThrow } from "@earendil-works/pi-durable/env";
import { ClickCount, type InputStep, Modifiers, MouseButton } from "../../contracts/browser.ts";
import type { Point, Spot, Upload } from "../../contracts/page.ts";
import { mimeForPath } from "../../lib/mime.ts";
import { arr, bool, int, num, obj, opt, str } from "../../lib/chord.ts";
import { MAX_FILE_BYTES } from "../../lib/file-limits.ts";
import { chatFiles } from "../files.ts";
import { actionTool, aimed } from "./action.ts";
import type { BrowserToolsOptions } from "./call.ts";

const TRANSFER_MS = 60_000;
const DRAG_STEPS = 8;
const QUOTED = 80;
const tabId = opt(int());

function spotOf({ ref, x, y }: { ref?: string | undefined; x?: number | undefined; y?: number | undefined }, invalid: string): Spot {
	if (ref !== undefined && x === undefined && y === undefined) return { ref };
	if (ref === undefined && x !== undefined && y !== undefined) return { x, y };
	throw new Error(invalid);
}

const elementOf = (ref: string | undefined) => ref === undefined ? undefined : { ref };

function clickSteps(at: Point, button: MouseButton, count: number, modifiers: Modifiers | undefined): InputStep[] {
	const steps: InputStep[] = [{ kind: "move", ...at, modifiers }];
	for (let clickCount = 1; clickCount <= count; clickCount++) {
		steps.push({ kind: "down", ...at, button, clickCount, modifiers }, { kind: "up", ...at, button, clickCount, modifiers });
	}
	return steps;
}

function dragSteps(from: Point, to: Point): InputStep[] {
	const held = { button: "left", clickCount: 1 } as const;
	const steps: InputStep[] = [{ kind: "move", ...from }, { kind: "down", ...from, ...held }, { kind: "pause", ms: 50 }];
	for (let step = 1; step <= DRAG_STEPS; step++) {
		const share = step / DRAG_STEPS;
		steps.push({ kind: "move", x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share }, { kind: "pause", ms: 16 });
	}
	return [...steps, { kind: "pause", ms: 50 }, { kind: "up", ...to, ...held }];
}

export const pageActions = (options: BrowserToolsOptions) => [
	actionTool(options, {
		name: "page_click",
		description:
			"Click the element with this `ref`, or at viewport coordinates `x`/`y` (the space of page_screenshot " +
			"and page_inspect's `box`, for things no snapshot names like canvas controls): pass a ref, or x and y " +
			"together. The target is scrolled into view, pressed and released as a pointer would. `button` makes " +
			"it a right or middle click, `count` a double or triple click, `modifiers` holds keys during it. Use it " +
			"for buttons, links, checkboxes, radios, tabs and menu items. The result reports what changed — a " +
			"navigation, an opened dialog, elements that appeared, a tab the click opened — so a new snapshot is " +
			"often unnecessary; take one when refs went stale or you need to see more.",
		parameters: obj({ ref: opt(str()), x: opt(num()), y: opt(num()), button: opt(MouseButton), count: opt(ClickCount), modifiers: opt(Modifiers), tabId }),
		plan: ({ button = "left", count = 1, modifiers, ...place }) => {
			const at = spotOf(place, "Pass either a ref, or x and y together.");
			return {
				on: at,
				start: async (page, start, context) => aimed(await page.click({ at, button, count, modifiers: modifiers ?? [], ...start }, context), (aim, { input }) =>
					input(...clickSteps(aim.at, button, button === "left" ? count : 1, modifiers))),
			};
		},
	}),
	actionTool(options, {
		name: "page_type",
		description:
			"Type text into the text field or editable element with this `ref`, replacing its content; `submit` presses " +
			"Enter after it. A ref naming a page component types into the field it hosts inside. Without `ref` it types " +
			"into the field that has the keyboard focus — with native input, also one inside another site's frame, " +
			"focused by a page_click at its coordinates. Not for dropdowns (page_select) or checkboxes (page_click). " +
			"The result reports the value the field actually holds, which the page may have reformatted or rejected.",
		parameters: obj({ ref: opt(str()), text: str(), submit: opt(bool()), tabId }),
		plan: ({ ref, text, submit = false }) => ({
			on: elementOf(ref),
			does: `“${text.slice(0, QUOTED)}”`,
			start: async (page, start, context) => aimed(await page.type({ ref, text, submit, ...start }, context), async (aim, { input, page, context }) => {
				const select: InputStep[] = aim.selectAll ? [{ kind: "key", key: "a", command: "selectAll" }] : [];
				const { dialog } = await input(...select, text ? { kind: "text", text } : { kind: "key", key: "Delete" });
				if (dialog) return { dialog };
				const { value, note } = ref === undefined ? {} : await page.field({ ref, text }, context);
				const submitted = submit ? await input({ kind: "key", key: "Enter" }) : {};
				return { ...submitted, ...(value === undefined ? {} : { value }), ...(note === undefined ? {} : { detail: `${aim.detail} ${note}` }) };
			}),
		}),
	}),
	actionTool(options, {
		name: "page_select",
		description:
			"Choose an option of the `<select>` with this `ref`, by the option's visible label or its value. " +
			"The result reports the option actually selected.",
		parameters: obj({ ref: str(), option: str(), tabId }),
		plan: ({ ref, option }) => ({
			on: { ref },
			does: option,
			start: async (page, { receiptId }, context) => ({ done: await page.select({ ref, option, receiptId }, context) }),
		}),
	}),
	actionTool(options, {
		name: "page_press",
		description:
			"Press a key (Enter, Escape, Tab, ArrowDown, a letter…) on the element with this `ref`, or on the focused " +
			"element. Enter submits a field's form and activates a button or link. It sends key events to the page: it " +
			"does not type text (page_type) and cannot trigger browser shortcuts.",
		parameters: obj({ key: str({ min: 1, max: 32 }), ref: opt(str()), modifiers: opt(Modifiers), tabId }),
		plan: ({ key, ref, modifiers }) => ({
			on: elementOf(ref),
			does: key,
			start: async (page, start, context) => aimed(await page.press({ ref, key, modifiers: modifiers ?? [], ...start }, context), (_aim, { input }) =>
				input({ kind: "key", key, modifiers })),
		}),
	}),
	actionTool(options, {
		name: "page_hover",
		description: "Move the pointer over the element with this `ref`, to open a hover menu or tooltip.",
		parameters: obj({ ref: str(), tabId }),
		safe: true,
		plan: ({ ref }) => ({
			on: { ref },
			start: async (page, start, context) => aimed(await page.hover({ ref, ...start }, context), ({ at }, { input }) => input({ kind: "move", ...at })),
		}),
	}),
	actionTool(options, {
		name: "page_drag",
		description:
			"Drag from the element with this `ref` — or from viewport point `x`/`y` — and drop on the element with " +
			"`toRef`, or at point `toX`/`toY`, as a pointer would: reordering lists, moving cards between columns, " +
			"sliders, canvas objects. Both ends must be on screen together. The result reports what changed.",
		parameters: obj({ ref: opt(str()), x: opt(num()), y: opt(num()), toRef: opt(str()), toX: opt(num()), toY: opt(num()), tabId }),
		plan: ({ ref, x, y, toRef, toX, toY }) => {
			const invalid = "Pass where the drag starts — ref, or x and y — and where it ends — toRef, or toX and toY.";
			const from = spotOf({ ref, x, y }, invalid);
			const to = spotOf({ ref: toRef, x: toX, y: toY }, invalid);
			return {
				on: from,
				start: async (page, start, context) => aimed(await page.drag({ from, to, ...start }, context), (aim, { input }) => input(...dragSteps(aim.from, aim.to))),
			};
		},
	}),
	actionTool(options, {
		name: "page_scroll",
		description:
			"Scroll the element with this `ref` into view. With `pixels` (negative: up), scroll by that much whatever " +
			"scrolls there, as a mouse wheel would: the page, or a panel or list inside it — under `ref`, or else under " +
			"the middle of the viewport. With neither, scroll a screenful down. Says what scrolled and whether it reached " +
			"the top or bottom, and reports what the scroll loaded, like an action.",
		parameters: obj({ ref: opt(str()), pixels: opt(int()), tabId }),
		safe: true,
		plan: ({ ref, pixels }) => ({
			on: elementOf(ref),
			start: async (page, start, context) => aimed(await page.scroll({ ref, pixels, ...start }, context), ({ at, deltaY }, { input }) =>
				input({ kind: "move", ...at }, { kind: "wheel", ...at, deltaY })),
		}),
	}),
	actionTool(options, {
		name: "page_upload",
		description:
			"Attach files from this chat's files to a file input: `ref` is the input, its label, or the element " +
			"holding it (page components and frames included); `paths` names files in this chat (up to 10, " +
			`${MAX_FILE_BYTES / 1024 / 1024} MiB total). The result reports the files attached and any that do ` +
			"not match the input's `accept`.",
		parameters: obj({ ref: str(), paths: arr(str(), { min: 1, max: 10 }), tabId }),
		plan: async ({ ref, paths }, { api, context }) => {
			const env = chatFiles(api);
			const files: Upload[] = [];
			let total = 0;
			for (const path of paths) {
				const absolute = getOrThrow(await env.absolutePath(path, context));
				const data = getOrThrow(await env.readBinaryFile(path, context));
				total += data.length;
				if (total > MAX_FILE_BYTES) throw new Error(`The files total more than ${MAX_FILE_BYTES / 1024 / 1024} MiB: attach fewer at a time.`);
				files.push({ name: absolute.split("/").at(-1)!, type: mimeForPath(absolute), data });
			}
			return {
				on: { ref },
				does: files.map((file) => file.name).join(", "),
				busyMs: TRANSFER_MS,
				start: async (page, { receiptId }, context) => ({ done: await page.upload({ ref, files, receiptId }, context) }),
			};
		},
	}),
];
