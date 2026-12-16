import type { AimArgs, Aimed, UploadArgs } from "../contracts/page.ts";
import { LIMITS } from "../tools/page-limits.ts";
import { type PageToolArgs as Args, WAIT } from "../tools/page-tools.ts";
import { blobPart } from "../lib/bytes.ts";
import { clip, squash, take } from "./limits.ts";
import { atPoint, CAPTIONED, deepMatching, element, focusedElement, foreignFrame, HIGHLIGHT_TAG, inputType, INTERACTIVE, isAnchor, isButton, isDisabled, isHtml, isInput, isSelect, isTextArea, lineOf, matching, nameOf, own, parentOf, peek, roleOf, tagOf, textOf, topRect, visible } from "./tree.ts";

const DIALOGS = "dialog[open], [role=dialog], [role=alertdialog]";

/** The page's recent uncaught errors, numbered, as its own world reported them. */
const pageErrors: { seq: number; message: string }[] = [];
let errorSeq = 0;
const KEEP_ERRORS = 20;

export function watchErrors(name: string) {
	document.addEventListener(name, (event) => {
		pageErrors.push({ seq: ++errorSeq, message: clip(squash(String((event as CustomEvent).detail)), LIMITS.errorMessage)[0] });
		if (pageErrors.length > KEEP_ERRORS) pageErrors.shift();
	});
}

const openDialogs = () => matching(DIALOGS).filter(visible);
/** How many interactive candidates the pre-action scan reads at most. */
const RECORD_SCAN = 5_000;
function recordBefore() {
	const interactive = new Set<Element>();
	let scanned = 0;
	for (const candidate of deepMatching(document.documentElement, INTERACTIVE)) {
		if (++scanned > RECORD_SCAN) break;
		if (visible(candidate)) interactive.add(candidate);
	}
	return { dialogs: new Set(openDialogs()), interactive, errorSeq };
}

function dialogName(dialog: Element): string {
	const labelled = dialog.getAttribute("aria-label")
		?? dialog.querySelector("h1, h2, h3, h4, h5, h6, [role=heading]")?.textContent;
	return clip(squash(labelled ?? ""), LIMITS.name)[0] || nameOf(dialog);
}

/** The state after one action: where the page is, what it opened, what appeared, what the target became. */
function settled(name: string | undefined, before: ReturnType<typeof recordBefore>) {
	const appeared = [];
	let appearedMore = false;
	for (const candidate of deepMatching(document.documentElement, INTERACTIVE)) {
		if (before.interactive.has(candidate) || !visible(candidate)) continue;
		if (appeared.length >= LIMITS.appeared) {
			appearedMore = true;
			break;
		}
		appeared.push(lineOf(candidate));
	}
	const target = name === undefined ? undefined : peek(name);
	const errors = [...new Set(pageErrors.filter(({ seq }) => seq > before.errorSeq).map(({ message }) => message))].slice(0, LIMITS.errors);
	return {
		url: clip(location.href, LIMITS.url)[0],
		title: clip(document.title, LIMITS.title)[0],
		opened: [...new Set(openDialogs().filter((dialog) => !before.dialogs.has(dialog)).map(dialogName))],
		appeared,
		appearedMore,
		...(target?.isConnected ? { target: lineOf(target) } : {}),
		...(name !== undefined && !target?.isConnected ? { targetGone: true } : {}),
		...(errors.length ? { errors } : {}),
	};
}

const MAX_PENDING_RECEIPTS = 16;
const RECEIPT_TTL_MS = 30_000;

export function actionReceipts() {
	const pending = new Map<string, { before: ReturnType<typeof recordBefore>; timer: ReturnType<typeof setTimeout> }>();
	const forget = (id: string) => {
		const receipt = pending.get(id);
		if (receipt) clearTimeout(receipt.timer);
		pending.delete(id);
		return receipt?.before;
	};
	const remember = (receiptId: string, before: ReturnType<typeof recordBefore>) => {
		forget(receiptId);
		if (pending.size >= MAX_PENDING_RECEIPTS) forget(pending.keys().next().value!);
		pending.set(receiptId, { before, timer: setTimeout(() => forget(receiptId), RECEIPT_TTL_MS) });
	};
	return {
		run<A extends object, R>(act: (args: A) => R) {
			return async (args: A & { receiptId?: string }) => {
				const { receiptId } = args;
				if (!receiptId) return act(args);
				const before = recordBefore();
				const result = act(args);
				remember(receiptId, before);
				return result;
			};
		},
		/** The baseline of an action the page does not perform itself: native input acts after this returns. */
		begin(receiptId: string | undefined) {
			if (receiptId) remember(receiptId, recordBefore());
		},
		settled({ receiptId, ref }: { receiptId: string; ref?: string }) {
			const before = forget(receiptId);
			return before ? settled(ref, before) : null;
		},
	};
}

const label = (target: Element) => `${roleOf(target)} "${nameOf(target)}"`;

function center(target: Element) {
	const rect = target.getBoundingClientRect();
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** A transient marker where an action points: a box around the element, a ring at a coordinate click. */
let highlightHost: HTMLElement | undefined;
let highlightRoot: ShadowRoot | undefined;
function flash(box: { x: number; y: number; width: number; height: number }, ring = false) {
	try {
		if (!highlightHost?.isConnected || !highlightRoot) {
			highlightHost = document.createElement(HIGHLIGHT_TAG);
			highlightRoot = highlightHost.attachShadow({ mode: "closed" });
			document.documentElement.append(highlightHost);
		}
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
		const size = ring ? 28 : 0;
		const at = ring ? { x: box.x - size / 2, y: box.y - size / 2, width: size, height: size } : box;
		const mark = document.createElement("div");
		mark.style.cssText =
			`position:fixed;left:${at.x}px;top:${at.y}px;width:${at.width}px;height:${at.height}px;` +
			"pointer-events:none;z-index:2147483647;border:2px solid #3b82f6;" +
			`border-radius:${ring ? "50%" : "4px"};box-shadow:0 0 0 3px rgba(59,130,246,.35);` +
			`background:rgba(59,130,246,.08);${calm ? "" : "transition:opacity .3s ease .55s;"}`;
		highlightRoot.append(mark);
		setTimeout(() => { if (!calm) mark.style.opacity = "0"; }, 550);
		setTimeout(() => mark.remove(), 900);
	} catch { /* feedback only: it must never fail an action */ }
}

interface Press {
	button?: number;
	buttons?: number;
	detail?: number;
	at?: { x: number; y: number };
	modifiers?: readonly string[];
}

function point(target: Element, kinds: readonly string[], press: Press = {}) {
	const win = own(target);
	const at = press.at ?? center(target);
	const modifiers = press.modifiers ?? [];
	const init = {
		cancelable: true, composed: true, view: win,
		button: press.button ?? 0, buttons: press.buttons ?? 0, detail: press.detail ?? 1,
		clientX: at.x, clientY: at.y,
		altKey: modifiers.includes("Alt"), ctrlKey: modifiers.includes("Control"),
		metaKey: modifiers.includes("Meta"), shiftKey: modifiers.includes("Shift"),
	};
	let allowed = true;
	for (const kind of kinds) {
		const bubbles = !kind.endsWith("enter");
		const event = kind.startsWith("pointer") && win.PointerEvent
			? new win.PointerEvent(kind, { ...init, bubbles, pointerId: 1, pointerType: "mouse", isPrimary: true })
			: new win.MouseEvent(kind, { ...init, bubbles });
		allowed = target.dispatchEvent(event) && allowed;
	}
	return allowed;
}

const HOVER = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"];

export function hover({ ref }: Args<"page_hover">) {
	const target = element(ref);
	target.scrollIntoView({ block: "center", inline: "nearest" });
	point(target, HOVER);
	flash(topRect(target));
	return { ok: true, detail: `Hovering ${label(target)}.` };
}

export function click({ ref: name, x, y, button = "left", count = 1, modifiers = [] }: Args<"page_click">) {
	if (name !== undefined && (x !== undefined || y !== undefined)) throw new Error("Pass either ref or x and y, not both.");
	if (name === undefined && (x === undefined || y === undefined)) throw new Error("Pass a ref, or x and y together.");
	let target: Element;
	let at: { x: number; y: number } | undefined;
	if (name !== undefined) {
		target = element(name);
		target.scrollIntoView({ block: "center", inline: "nearest" });
	} else {
		if (x! < 0 || y! < 0 || x! >= innerWidth || y! >= innerHeight) {
			throw new Error(`The point (${x}, ${y}) is outside the ${innerWidth}×${innerHeight} viewport.`);
		}
		const found = atPoint(x!, y!);
		if (!found) throw new Error(`Nothing is at (${x}, ${y}).`);
		target = found.element;
		at = { x: found.x, y: found.y };
	}
	if (isDisabled(target)) throw new Error(`${label(target)} is disabled.`);
	const press: Press = { at, modifiers };
	const marker = () => flash(name === undefined ? { x: x!, y: y!, width: 0, height: 0 } : topRect(target), name === undefined);
	if (button === "right" || button === "middle") {
		const right = button === "right";
		if (right) point(target, HOVER, press);
		point(target, ["pointerdown", "mousedown"], { ...press, button: right ? 2 : 1, buttons: right ? 2 : 4 });
		point(target, ["pointerup", "mouseup"], { ...press, button: right ? 2 : 1 });
		point(target, [right ? "contextmenu" : "auxclick"], { ...press, button: right ? 2 : 1 });
		marker();
		return { ok: true, detail: `${right ? "Right-clicked" : "Middle-clicked"} ${label(target)}.` };
	}
	// Widgets that open on press (menus, comboboxes) listen for these, not for `click`.
	point(target, HOVER, press);
	let coveredBy: Element | null = null;
	for (let tap = 1; tap <= count; tap++) {
		const up = { ...press, button: 0, detail: tap };
		if (point(target, ["pointerdown", "mousedown"], { ...up, buttons: 1 }) && isHtml(target)) target.focus({ preventScroll: true });
		point(target, ["pointerup", "mouseup"], up);
		if (tap > 1) {
			point(target, ["click"], up);
			if (tap === 2) point(target, ["dblclick"], up);
			continue;
		}
		const spot = at ?? center(target);
		const scope = target.getRootNode() as Document | ShadowRoot;
		const top = typeof scope.elementFromPoint === "function" ? scope.elementFromPoint(spot.x, spot.y) : document.elementFromPoint(spot.x, spot.y);
		coveredBy = top !== null && top !== target && !target.contains(top) && !top.contains(target) ? top : null;
		// The activation itself: follows links, toggles checkboxes and submits forms as a user's click does.
		if (isHtml(target)) target.click();
		else target.dispatchEvent(new (own(target).MouseEvent)("click", { bubbles: true, cancelable: true, composed: true }));
	}
	marker();
	const clicked = count === 1 ? `Clicked ${label(target)}.` : `Clicked ${label(target)} ${count} times.`;
	return { ok: true, detail: `${clicked}${coveredBy ? ` A ${tagOf(coveredBy)} element covers it: if nothing changed, deal with that one first.` : ""}` };
}

function key(target: Element, name: string, modifiers: readonly string[] = []) {
	const win = own(target);
	const init = {
		key: name, code: /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : name === " " ? "Space" : name,
		bubbles: true, cancelable: true, composed: true, view: win,
		altKey: modifiers.includes("Alt"), ctrlKey: modifiers.includes("Control"), metaKey: modifiers.includes("Meta"), shiftKey: modifiers.includes("Shift"),
	};
	const down = target.dispatchEvent(new win.KeyboardEvent("keydown", init));
	const pressed = down && (name.length > 1 && name !== "Enter" || target.dispatchEvent(new win.KeyboardEvent("keypress", init)));
	target.dispatchEvent(new win.KeyboardEvent("keyup", init));
	return pressed;
}

/** What the browser does for a real Enter or Space, which a scripted key event does not trigger. */
function activate(target: Element, name: string) {
	if (name !== "Enter" && name !== " ") return;
	const type = inputType(target);
	const toggle = type === "checkbox" || type === "radio";
	const button = isButton(target) || isAnchor(target) || target.tagName === "SUMMARY"
		|| (type !== undefined && CAPTIONED.has(type)) || target.getAttribute("role") === "button";
	if (button || (toggle && name === " ")) {
		if (isHtml(target)) target.click();
	} else if (name === "Enter" && isInput(target)) target.form?.requestSubmit();
}

export function press({ key: name, ref, modifiers = [] }: Args<"page_press">) {
	const target = ref !== undefined ? element(ref) : document.activeElement ?? document.body;
	if (ref !== undefined) {
		if (isHtml(target)) target.focus({ preventScroll: true });
		flash(topRect(target));
	}
	const pressed = name === "Space" ? " " : name;
	if (key(target, pressed, modifiers) && !modifiers.length) activate(target, pressed);
	return { ok: true, detail: `Pressed ${[...modifiers, name].join("+")} on ${label(target)}.` };
}

const UNTYPABLE = new Set(["checkbox", "radio", "file", "submit", "button", "reset", "image", "range", "color", "hidden"]);
/** Inputs a trusted press opens a browser-drawn picker for, which nothing here could close again. */
const PICKERS = new Set(["date", "datetime-local", "month", "week", "time", "color", "file"]);

/** What a field holds after an action: its value, its editable text or its selected option's text. */
function fieldValue(target: Element): string {
	return isSelect(target) ? (target.selectedOptions[0]?.text ?? "")
		: isInput(target) || isTextArea(target) ? target.value
		: isHtml(target) && target.isContentEditable ? textOf(target)
		: "";
}

/** A field's value after an action, and a note when the page did not keep what was given. */
export function readback(actual: string, requested: string): { value: string; note?: string } {
	const [value] = clip(squash(actual), LIMITS.name);
	if (squash(actual) === squash(requested)) return { value };
	return { value, note: `The field now holds "${value}": the page may have reformatted or rejected it.` };
}

const FIELDS = "input:not([type=hidden]), textarea, [contenteditable=''], [contenteditable=true]";

/** The field an element is — or the first usable one it hosts, when a ref names a page component. */
function fieldFor(target: Element): Element {
	if (isSelect(target)) throw new Error(`${label(target)} is a dropdown: choose an option with page_select.`);
	if (isInput(target) && UNTYPABLE.has(target.type)) throw new Error(`${label(target)} takes no text: use page_click.`);
	if (isInput(target) || isTextArea(target) || (isHtml(target) && target.isContentEditable)) return target;
	for (const each of deepMatching(target, FIELDS)) {
		if (isInput(each) && UNTYPABLE.has(each.type)) continue;
		if (isDisabled(each) || (each as HTMLInputElement).readOnly) continue;
		return each;
	}
	throw new Error(`${label(target)} is not a text field.`);
}

/** The field page_type acts on: by ref, else the one with the keyboard focus. */
function typingTarget(ref: string | undefined): HTMLElement {
	if (ref !== undefined) return fieldFor(element(ref)) as HTMLElement;
	const focused = focusedElement();
	if (focused && foreignFrame(focused)) {
		throw new Error("The keyboard focus is inside another site's frame: only native input types there (Chromium, with native input on).");
	}
	if (!focused || !(isInput(focused) || isTextArea(focused) || (isHtml(focused) && focused.isContentEditable))) {
		throw new Error("No text field has the keyboard focus: click the field first, or pass its ref.");
	}
	return focused as HTMLElement;
}

export function type({ ref, text, submit }: Args<"page_type">) {
	const target = typingTarget(ref);
	if (isDisabled(target) || (target as HTMLInputElement).readOnly) throw new Error(`${label(target)} is read-only.`);
	target.scrollIntoView({ block: "center", inline: "nearest" });
	target.focus({ preventScroll: true });
	const win = own(target);
	if (isInput(target) || isTextArea(target)) {
		// The native setter, so frameworks that track the value see the change.
		const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")?.set;
		setter?.call(target, text);
		target.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
		target.dispatchEvent(new win.Event("change", { bubbles: true }));
	} else if (target.isContentEditable) {
		// Through the editing command: rich-text editors keep their own model and ignore a replaced `textContent`.
		win.getSelection()?.selectAllChildren(target);
		if (!target.ownerDocument.execCommand("insertText", false, text)) {
			target.textContent = text;
			target.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
		}
	}
	flash(topRect(target));
	// Read back before the Enter: a form that clears the field on submit must not read as a rejection.
	// A password field reports nothing: what was typed into it must not reach the model.
	const back = isInput(target) && target.type === "password" ? undefined : readback(fieldValue(target), text);
	if (submit && key(target, "Enter")) activate(target, "Enter");
	return {
		ok: true,
		detail: `Typed into ${label(target)}.${back?.note ? ` ${back.note}` : ""}`,
		...(back === undefined ? {} : { value: back.value }),
	};
}

export function select({ ref, option }: Args<"page_select">) {
	const target = element(ref);
	if (!isSelect(target)) throw new Error(`${label(target)} is not a <select>: open it with page_click and click the option.`);
	if (isDisabled(target)) throw new Error(`${label(target)} is disabled.`);
	const options = [...target.options].filter((each) => !each.disabled);
	const wanted = squash(option);
	const found = options.find((each) => each.value === option) ?? options.find((each) => squash(each.text) === wanted)
		?? options.find((each) => squash(each.text).toLowerCase() === wanted.toLowerCase());
	if (!found) {
		const [shown, more] = take(options.map((each) => squash(each.text)), 30);
		throw new Error(`${label(target)} has no option "${option}". Options: ${shown.join(" | ")}${more ? " | …" : ""}`);
	}
	target.focus({ preventScroll: true });
	found.selected = true;
	const win = own(target);
	target.dispatchEvent(new win.Event("input", { bubbles: true }));
	target.dispatchEvent(new win.Event("change", { bubbles: true }));
	flash(topRect(target));
	const back = readback(fieldValue(target), found.text);
	return { ok: true, detail: `Selected "${squash(found.text)}" in ${label(target)}.${back.note ? ` ${back.note}` : ""}`, value: back.value };
}

/** The file input a ref names: itself, a label's control, or the first it contains (components and frames included). */
function fileInputOf(target: Element): HTMLInputElement {
	if (isInput(target) && target.type === "file") return target;
	const controlled = target.localName === "label" ? (target as HTMLLabelElement).control : null;
	if (controlled && isInput(controlled) && controlled.type === "file") return controlled;
	for (const each of deepMatching(target, "input[type=file]")) if (isInput(each)) return each;
	throw new Error(`${label(target)} is not a file input: name the input, its label, or the element holding one.`);
}

/** The input's `accept` list: a mismatch is reported, not refused — the files are attached regardless. */
function accepts(input: HTMLInputElement, file: { name: string; type: string }): boolean {
	const accept = input.accept.trim();
	if (!accept) return true;
	const extension = file.name.includes(".") ? `.${file.name.split(".").at(-1)!}`.toLowerCase() : "";
	const type = file.type.toLowerCase();
	return accept.split(",").some((part) => {
		const wanted = part.trim().toLowerCase();
		return wanted === extension || (wanted.endsWith("/*") && type.startsWith(wanted.slice(0, -1))) || type === wanted;
	});
}

export function upload({ ref: name, files }: UploadArgs) {
	const input = fileInputOf(element(name));
	if (isDisabled(input)) throw new Error(`${label(input)} is disabled.`);
	if (!input.multiple && files.length > 1) throw new Error(`${label(input)} takes a single file: pass just one.`);
	const win = own(input);
	const transfer = new win.DataTransfer();
	const missed = files.filter((file) => !accepts(input, file)).map((file) => file.name);
	for (const file of files) transfer.items.add(new win.File([blobPart(file.data)], file.name, { type: file.type }));
	input.files = transfer.files;
	input.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
	input.dispatchEvent(new win.Event("change", { bubbles: true, composed: true }));
	flash(topRect(input));
	return {
		ok: true,
		detail:
			`Attached ${files.map((file) => file.name).join(", ")} to ${label(input)}.` +
			(missed.length ? ` ${missed.join(", ")} do not match accept="${input.accept}".` : ""),
	};
}

export function scroll({ ref, pixels }: Args<"page_scroll">) {
	if (ref !== undefined) element(ref).scrollIntoView({ block: "center", inline: "nearest" });
	else window.scrollBy({ top: pixels ?? window.innerHeight * 0.8 });
	return { ok: true, detail: `scrollY=${Math.round(window.scrollY)}` };
}

const WAIT_STEP_MS = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function wait({ selector, text, gone = false, timeoutMs = WAIT.default }: Args<"page_wait">) {
	if (selector !== undefined && text !== undefined) throw new Error("Pass either selector or text, not both.");
	if (selector === undefined && text === undefined) {
		await sleep(timeoutMs);
		return { ok: true, detail: `Waited ${timeoutMs} ms.` };
	}
	// An invalid selector fails now, not after the timeout.
	const present = () => selector !== undefined ? matching(selector).some(visible) : textOf(document.body ?? document.documentElement).includes(text!);
	const what = selector ?? `"${text}"`;
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (present() !== gone) return { ok: true, detail: `${what} ${gone ? "is gone" : "is there"}.` };
		if (Date.now() >= deadline) return { ok: false, detail: `${what} ${gone ? "was still there" : "did not appear"} after ${timeoutMs} ms.` };
		await sleep(WAIT_STEP_MS);
	}
}

// ── Native input ────────────────────────────────────────────────────────────────────────────────────────────────────
// The Engine presses with the browser's own input (the debugger); the page only readies the action: it finds the
// point, scrolls, focuses, and says when page events must act instead.

const INSTANT_CENTER: ScrollIntoViewOptions = { block: "center", inline: "nearest", behavior: "instant" };

/** A widget a trusted press would open outside the page — a dropdown, a picker, a file chooser — out of reach to close. */
function nativeWidget(target: Element): boolean {
	if (isSelect(target) || target.closest("select")) return true;
	const type = inputType(target);
	if (type !== undefined && PICKERS.has(type)) return true;
	const control = target.localName === "label" ? (target as HTMLLabelElement).control : null;
	return control !== null && nativeWidget(control);
}

/** Whether a press that hits `hit` lands on `target`: `hit` is it or inside it, across page components and frames. */
function reaches(target: Element, hit: Element): boolean {
	for (let at: Element | null = hit; at; at = parentOf(at)) if (at === target) return true;
	return false;
}

const middleOf = (target: Element) => {
	const box = topRect(target);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const inViewport = ({ x, y }: { x: number; y: number }) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;

/** A top-viewport point a press on `target` reaches: its middle, or another point of it when something covers that. */
function pressPoint(target: Element): { x: number; y: number } | undefined {
	const box = topRect(target);
	for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const) {
		const at = { x: box.x + box.width * fx, y: box.y + box.height * fy };
		if (!inViewport(at)) continue;
		const hit = atPoint(at.x, at.y);
		if (hit && reaches(target, hit.element)) return at;
	}
	return undefined;
}

function elementAt(x: number, y: number): Element {
	if (!inViewport({ x, y })) throw new Error(`The point (${x}, ${y}) is outside the ${innerWidth}×${innerHeight} viewport.`);
	const found = atPoint(x, y);
	if (!found) throw new Error(`Nothing is at (${x}, ${y}).`);
	return found.element;
}

/** A trusted right press opens the browser's own menu unless the page draws one; nothing here could close it again. */
function guardContextMenu(target: Element) {
	for (const win of new Set<Window>([window, own(target)])) {
		// At the window, after the page's own listeners: a menu the page draws still opens.
		const guard = (event: Event) => { if (!event.defaultPrevented) event.preventDefault(); };
		win.addEventListener("contextmenu", guard);
		setTimeout(() => win.removeEventListener("contextmenu", guard), 2_000);
	}
}

function aimClick({ ref: name, x, y, button = "left", count = 1 }: AimArgs): Aimed {
	if (name !== undefined && (x !== undefined || y !== undefined)) throw new Error("Pass either ref or x and y, not both.");
	if (name === undefined && (x === undefined || y === undefined)) throw new Error("Pass a ref, or x and y together.");
	let target: Element;
	let at: { x: number; y: number } | undefined;
	if (name !== undefined) {
		target = element(name);
		if (nativeWidget(target)) return { native: false };
		target.scrollIntoView(INSTANT_CENTER);
		if (isDisabled(target)) throw new Error(`${label(target)} is disabled.`);
		at = pressPoint(target);
		// Covered everywhere: page events reach it, and their result names what covers it.
		if (!at) return { native: false };
	} else {
		target = elementAt(x!, y!);
		if (isDisabled(target)) throw new Error(`${label(target)} is disabled.`);
		if (nativeWidget(target)) return { native: false };
		at = { x: x!, y: y! };
	}
	if (button === "right") guardContextMenu(target);
	flash(name === undefined ? { ...at, width: 0, height: 0 } : topRect(target), name === undefined);
	const verb = button === "right" ? "Right-clicked" : button === "middle" ? "Middle-clicked" : "Clicked";
	const times = button === "left" && count > 1 ? ` ${count} times` : "";
	return { native: true, ...at, detail: `${verb} ${label(target)}${times}.` };
}

function aimHover({ ref }: AimArgs): Aimed {
	const target = element(ref ?? "");
	target.scrollIntoView(INSTANT_CENTER);
	flash(topRect(target));
	return { native: true, ...(pressPoint(target) ?? middleOf(target)), detail: `Hovering ${label(target)}.` };
}

function aimType({ ref }: AimArgs): Aimed {
	const focused = ref === undefined ? focusedElement() : null;
	if (focused && foreignFrame(focused)) return { native: true, frame: true, detail: "Typed into the focused field of a frame from another site." };
	const target = typingTarget(ref);
	if (isDisabled(target) || (target as HTMLInputElement).readOnly) throw new Error(`${label(target)} is read-only.`);
	if (nativeWidget(target)) return { native: false };
	target.scrollIntoView(INSTANT_CENTER);
	target.focus({ preventScroll: true });
	// Typing replaces the selection: all of the field's content.
	if (isInput(target) || isTextArea(target)) target.select();
	else own(target).getSelection()?.selectAllChildren(target);
	flash(topRect(target));
	return { native: true, detail: `Typed into ${label(target)}.`, ...(isInput(target) && target.type === "password" ? { secret: true } : {}) };
}

function aimPress({ ref, key: name = "", modifiers = [] }: AimArgs): Aimed {
	const target = ref !== undefined ? element(ref) : document.activeElement ?? document.body;
	if (nativeWidget(target)) return { native: false };
	if (ref !== undefined) {
		if (isHtml(target)) target.focus({ preventScroll: true });
		flash(topRect(target));
	}
	return { native: true, detail: `Pressed ${[...modifiers, name].join("+")} on ${label(target)}.` };
}

/** A drag's two ends, both on screen: the source scrolled to the middle, the target into view as near as it goes. */
function dragEnds({ ref, x, y, toRef, toX, toY }: { ref?: string; x?: number; y?: number; toRef?: string; toX?: number; toY?: number }) {
	const byRef = (name?: string, px?: number, py?: number) => name !== undefined && px === undefined && py === undefined;
	const byPoint = (name?: string, px?: number, py?: number) => name === undefined && px !== undefined && py !== undefined;
	if (!(byRef(ref, x, y) || byPoint(ref, x, y)) || !(byRef(toRef, toX, toY) || byPoint(toRef, toX, toY))) {
		throw new Error("Pass where the drag starts — ref, or x and y — and where it ends — toRef, or toX and toY.");
	}
	const named = ref === undefined ? undefined : element(ref);
	const goal = toRef === undefined ? undefined : element(toRef);
	named?.scrollIntoView(INSTANT_CENTER);
	if (goal && !inViewport(middleOf(goal))) goal.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
	const from = named ? pressPoint(named) ?? middleOf(named) : { x: x!, y: y! };
	const to = goal ? pressPoint(goal) ?? middleOf(goal) : { x: toX!, y: toY! };
	if (!inViewport(from) || !inViewport(to)) {
		throw new Error("Both ends of the drag must be on screen together: scroll so they are, or drag in steps.");
	}
	return { source: named ?? elementAt(from.x, from.y), target: goal ?? elementAt(to.x, to.y), from, to };
}

function aimDrag(args: AimArgs): Aimed {
	const { source, target, from, to } = dragEnds(args);
	flash(topRect(source));
	flash(topRect(target));
	return { native: true, ...from, toX: to.x, toY: to.y, detail: `Dragged ${label(source)} to ${label(target)}.` };
}

export function aim(args: AimArgs): Aimed {
	switch (args.action) {
		case "click": return aimClick(args);
		case "hover": return aimHover(args);
		case "type": return aimType(args);
		case "press": return aimPress(args);
		case "drag": return aimDrag(args);
	}
}

/** What a native page_type left in the field; a password field reports nothing. */
export function field({ ref, text }: { ref: string; text: string }): { value?: string; note?: string } {
	const target = fieldFor(element(ref));
	return isInput(target) && target.type === "password" ? {} : readback(fieldValue(target), text);
}

/** page_drag with page events: pointer events around the HTML drag and drop events, as a drag library listens for. */
export function drag(args: Args<"page_drag">) {
	const { source, target, from, to } = dragEnds(args);
	// Each element's own document coordinates: frames offset them from the top viewport.
	const local = (each: Element, point: { x: number; y: number }) => {
		const top = topRect(each);
		const box = each.getBoundingClientRect();
		return { x: point.x - top.x + box.left, y: point.y - top.y + box.top };
	};
	const at = local(source, from);
	const dropAt = local(target, to);
	point(source, HOVER, { at });
	point(source, ["pointerdown", "mousedown"], { at, buttons: 1 });
	const draggable = source.closest("[draggable=true], a[href], img");
	const transfer = new (own(source).DataTransfer)();
	const fire = (each: Element, type: string, spot: { x: number; y: number }) => each.dispatchEvent(new (own(each).DragEvent)(type, {
		bubbles: true, cancelable: true, composed: true, clientX: spot.x, clientY: spot.y, dataTransfer: transfer,
	}));
	let started = false;
	let accepted = false;
	if (draggable) started = fire(draggable, "dragstart", at);
	point(target, ["pointerover", "mouseover", "pointermove", "mousemove"], { at: dropAt, buttons: 1 });
	if (started) {
		fire(target, "dragenter", dropAt);
		// A drop target cancels dragover to accept the drop.
		accepted = !fire(target, "dragover", dropAt);
		if (accepted) fire(target, "drop", dropAt);
		fire(draggable!, "dragend", at);
	}
	point(target, ["pointerup", "mouseup"], { at: dropAt });
	flash(topRect(target));
	return { ok: true, detail: `Dragged ${label(source)} to ${label(target)}.${started && !accepted ? " The target did not take the drop." : ""}` };
}
