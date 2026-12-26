import { getOrThrow } from "@earendil-works/pi-durable/env";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { ClickCount, type InputStep, Modifiers, MouseButton } from "../../contracts/browser.ts";
import type { Point, Upload } from "../../contracts/page.ts";
import { atArgs, dragArgs } from "../../contracts/tool-args.ts";
import { mimeForPath } from "../../lib/mime.ts";
import { about, arr as list, choice } from "../../lib/chord.ts";
import { chordOf, heldKeys } from "../../lib/keys.ts";
import { MAX_PAGE_UPLOAD_BYTES } from "../../lib/file-limits.ts";
import { chatFiles } from "../workspace/chat-files.ts";
import { actionTool, aimed } from "./action.ts";
import type { BrowserToolsOptions } from "./call.ts";
import { elementOf, place, POINT, spotOf, tabId } from "./params.ts";

const TRANSFER_MS = 60_000;
const DRAG_STEPS = 8;
const QUOTED = 80;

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

const modifiers = opt(about(list(choice(["Alt", "Control", "Meta", "Shift", "ControlOrMeta"]), { max: 4 }),
	"Keys held meanwhile. ControlOrMeta is Command on a Mac, Control elsewhere."));
const onMac = () => /^Mac/.test(navigator.platform);

export const pageActions = (options: BrowserToolsOptions) => [
	actionTool(options, {
		name: "page_click",
		description:
			"Click an element or a point, as a pointer would: buttons, links, checkboxes, radios, tabs, menu items. Points, which " +
			"page_screenshot and page_inspect's box share, are for what has no ref, such as things drawn on a canvas.",
		parameters: obj({
			at: place(`An element's ref, such as b12, or ${POINT}.`),
			button: opt(about(MouseButton, "Default left.")),
			count: opt(about(ClickCount, "2 is a double click, 3 a triple one.")),
			modifiers, tabId,
		}),
		prepare: atArgs,
		plan: ({ at: where, button = "left", count = 1, modifiers: held }) => {
			const at = spotOf(where);
			const modifiers = held && heldKeys(held, onMac());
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
			"Type into a text field or editable element, replacing what it holds. The result gives the value the field then has, " +
			"which the page may have reformatted or rejected. Dropdowns take page_select, checkboxes page_click.",
		parameters: obj({
			at: opt(str({ description: "The field's ref, or that of a page component that holds one. Default: the field with the keyboard focus." })),
			text: str(),
			submit: opt(bool({ description: "Press Enter after it." })),
			tabId,
		}),
		plan: ({ at: ref, text, submit = false }) => ({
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
		description: "Choose an option of a dropdown (a `<select>`). The result gives the option it then has.",
		parameters: obj({ at: str({ description: "The dropdown's ref." }), option: str({ description: "Its visible label, or its value." }), tabId }),
		plan: ({ at: ref, option }) => ({
			on: { ref },
			does: option,
			start: async (page, { receiptId }, context) => ({ done: await page.select({ ref, option, receiptId }, context) }),
		}),
	}),
	actionTool(options, {
		name: "page_press",
		description:
			"Press a key on an element: Enter submits a field's form and activates a button or link. It types no text (page_type " +
			"does), though combinations such as ControlOrMeta+r can act as page or browser shortcuts.",
		parameters: obj({
			key: str({ minLength: 1, maxLength: 64, description: "Enter, Escape, Tab, ArrowDown, a letter…, or a combination such as ControlOrMeta+Enter." }),
			at: opt(str({ description: "An element's ref. Default: the element with the keyboard focus." })),
			modifiers, tabId,
		}),
		plan: ({ key: name, at: ref, modifiers: held = [] }) => {
			const { key, modifiers } = chordOf(name, held, onMac());
			return {
				on: elementOf(ref),
				does: [...modifiers, key].join("+"),
				start: async (page, start, context) => aimed(await page.press({ ref, key, modifiers, ...start }, context), (_aim, { input }) =>
					input({ kind: "key", key, modifiers })),
			};
		},
	}),
	actionTool(options, {
		name: "page_hover",
		description: "Move the pointer to a place, to open a hover menu or a tooltip.",
		parameters: obj({ at: place(`An element's ref, or ${POINT}.`), tabId }),
		prepare: atArgs,
		safe: true,
		plan: ({ at: where }) => {
			const at = spotOf(where);
			return {
				on: at,
				start: async (page, start, context) => aimed(await page.hover({ at, ...start }, context), ({ at }, { input }) => input({ kind: "move", ...at })),
			};
		},
	}),
	actionTool(options, {
		name: "page_drag",
		description:
			"Drag from one place and drop at another, as a pointer would: reorder a list, move a card, set a slider. Both must " +
			"be on screen together.",
		parameters: obj({ from: place(`What to drag: its ref, or ${POINT}.`), to: place(`Where to drop it: a ref, or ${POINT}.`), tabId }),
		prepare: dragArgs,
		plan: (ends) => {
			const from = spotOf(ends.from);
			const to = spotOf(ends.to);
			return {
				on: from,
				to,
				start: async (page, start, context) => aimed(await page.drag({ from, to, ...start }, context), (aim, { input }) => input(...dragSteps(aim.from, aim.to))),
			};
		},
	}),
	actionTool(options, {
		name: "page_scroll",
		description:
			"Bring an element into view, or scroll whatever scrolls at a place as a mouse wheel would: the page, or a panel or " +
			"list in it. Says what scrolled and whether it reached the end, and reports what that loaded.",
		parameters: obj({
			at: opt(place(`An element's ref, or ${POINT}. Default: the middle of the viewport.`)),
			pixels: opt(int({ description: "How far, negative for up. Default: until the element is in view, else a screenful down." })),
			tabId,
		}),
		prepare: atArgs,
		safe: true,
		plan: ({ at: where, pixels }) => {
			const at = where === undefined ? undefined : spotOf(where);
			return {
				on: at,
				start: async (page, start, context) => aimed(await page.scroll({ at, pixels, ...start }, context), ({ at, deltaY }, { input }) =>
					input({ kind: "move", ...at }, { kind: "wheel", ...at, deltaY })),
			};
		},
	}),
	actionTool(options, {
		name: "page_upload",
		description:
			"Attach files from the workspace or this chat's attachments to a file input. The result names those attached and any that do not match what " +
			"the input accepts.",
		parameters: obj({
			at: str({ description: "The ref of the input, its label, or the element or page component that holds it." }),
			paths: arr(str(), { minItems: 1, maxItems: 10, description: `At most ${MAX_PAGE_UPLOAD_BYTES / 1024 / 1024} MiB together.` }),
			tabId,
		}),
		plan: async ({ at: ref, paths }, { api, context }) => {
			const env = chatFiles(api);
			const files: Upload[] = [];
			let total = 0;
			for (const path of paths) {
				const absolute = getOrThrow(await env.absolutePath(path, context));
				const data = getOrThrow(await env.readBinaryFile(path, context));
				total += data.length;
				if (total > MAX_PAGE_UPLOAD_BYTES) throw new Error(`The files total more than ${MAX_PAGE_UPLOAD_BYTES / 1024 / 1024} MiB: attach fewer at a time.`);
				files.push({ name: absolute.split("/").at(-1)!, type: mimeForPath(absolute), data });
			}
			return {
				on: { ref },
				does: files.map((file) => file.name).join(", "),
				busyMs: TRANSFER_MS,
				start: async (page, { receiptId }, context) => ({ done: await page.upload({ ref, files, receiptId }, context) }),
			};
		},
		permissionPlan: ({ at: ref, paths }) => ({ on: { ref }, does: paths.map((path) => path.split("/").at(-1)).join(", ") }),
	}),
];
