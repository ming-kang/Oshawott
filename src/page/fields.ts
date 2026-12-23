import type { Modifiers } from "../contracts/browser.ts";
import type { Performed, Upload } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { blobPart } from "../lib/bytes.ts";
import { knownKey } from "../lib/keys.ts";
import { clip, squash } from "../lib/text.ts";
import { centerInView, label, nativeWidget } from "./aim.ts";
import { activate, change, key } from "./events.ts";
import { flashBox } from "./highlight.ts";
import { take } from "./shape.ts";
import { deepMatching, element, focusedElement, foreignFrame, isDisabled, isHtml, isInput, isSelect, isTextArea, own, textOf, topRect } from "./tree.ts";

const UNTYPABLE = new Set(["checkbox", "radio", "file", "submit", "button", "reset", "image", "range", "color", "hidden"]);
const FIELDS = "input:not([type=hidden]), textarea, [contenteditable=''], [contenteditable=true]";
const OPTIONS_SHOWN = 30;

const isPassword = (target: Element) => isInput(target) && target.type === "password";
const isTextField = (target: Element) => isInput(target) || isTextArea(target) || (isHtml(target) && target.isContentEditable);

function fieldValue(target: Element): string {
	return isSelect(target) ? (target.selectedOptions[0]?.text ?? "")
		: isInput(target) || isTextArea(target) ? target.value
		: isHtml(target) && target.isContentEditable ? textOf(target)
		: "";
}

export function readback(actual: string, requested: string): { value: string; note?: string } {
	const value = clip(squash(actual), LIMITS.name);
	if (squash(actual) === squash(requested)) return { value };
	return { value, note: `The field now holds "${value}": the page may have reformatted or rejected it.` };
}

const withReadback = (detail: string, { value, note }: ReturnType<typeof readback>): Performed => ({ detail: [detail, note].filter(Boolean).join(" "), value });

function fieldFor(target: Element): HTMLElement {
	if (isSelect(target)) throw new Error(`${label(target)} is a dropdown: choose an option with page_select.`);
	if (isInput(target) && UNTYPABLE.has(target.type)) throw new Error(`${label(target)} takes no text: use page_click.`);
	if (isTextField(target)) return target as HTMLElement;
	for (const each of deepMatching(target, FIELDS)) {
		if (isInput(each) && UNTYPABLE.has(each.type)) continue;
		if (isDisabled(each) || (each as HTMLInputElement).readOnly) continue;
		return each as HTMLElement;
	}
	throw new Error(`${label(target)} is not a text field.`);
}

function focusedField(focused: Element | null): HTMLElement {
	if (!focused || !isTextField(focused)) throw new Error("No text field has the keyboard focus: click the field first, or pass its ref.");
	return focused as HTMLElement;
}

function selectContent(target: HTMLElement) {
	if (isInput(target) || isTextArea(target)) target.select();
	else own(target).getSelection()?.selectAllChildren(target);
}

function replaceContent(target: HTMLElement, text: string) {
	const win = own(target);
	const typed = () => target.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
	if (isInput(target) || isTextArea(target)) {
		// The native setter, so frameworks that track the value see the change.
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")?.set?.call(target, text);
		typed();
		target.dispatchEvent(new win.Event("change", { bubbles: true }));
		return;
	}
	// Through the editing command: rich-text editors keep their own model and ignore a replaced `textContent`.
	selectContent(target);
	if (target.ownerDocument.execCommand("insertText", false, text)) return;
	target.textContent = text;
	typed();
}

export function typeText({ ref, text, submit, native }: { ref?: string; text: string; submit: boolean; native: boolean }) {
	const focused = ref === undefined ? focusedElement() : null;
	if (focused && foreignFrame(focused)) {
		if (!native) throw new Error("The keyboard focus is inside another site's frame: only native input types there (Chromium, with native input on).");
		return { aim: { detail: "Typed into the focused field of a frame from another site.", selectAll: true } };
	}
	const target = ref === undefined ? focusedField(focused) : fieldFor(element(ref));
	if (isDisabled(target) || (target as HTMLInputElement).readOnly) throw new Error(`${label(target)} is read-only.`);
	centerInView(target);
	target.focus({ preventScroll: true });
	flashBox(topRect(target));
	const detail = `Typed into ${label(target)}.`;
	if (native && !nativeWidget(target)) {
		selectContent(target);
		return { aim: { detail, selectAll: false } };
	}
	replaceContent(target, text);
	// Read back before the Enter: a form that clears the field on submit must not read as a rejection.
	const done = isPassword(target) ? { detail } : withReadback(detail, readback(fieldValue(target), text));
	if (submit && key(target, "Enter")) activate(target, "Enter");
	return { done };
}

export function field({ ref, text }: { ref: string; text: string }): { value?: string; note?: string } {
	const target = fieldFor(element(ref));
	return isPassword(target) ? {} : readback(fieldValue(target), text);
}

export function press({ ref, key: name, modifiers, native }: { ref?: string; key: string; modifiers: Modifiers; native: boolean }) {
	const target = ref === undefined ? document.activeElement ?? document.body : element(ref);
	if (ref !== undefined) {
		if (isHtml(target)) target.focus({ preventScroll: true });
		flashBox(topRect(target));
	}
	const detail = `Pressed ${[...modifiers, name].join("+")} on ${label(target)}.`;
	if (native && knownKey(name) && !nativeWidget(target)) return { aim: { detail } };
	const pressed = name === "Space" ? " " : name;
	if (key(target, pressed, modifiers) && !modifiers.length) activate(target, pressed);
	return { done: { detail } };
}

export function select({ ref, option }: { ref: string; option: string }): Performed {
	const target = element(ref);
	if (!isSelect(target)) throw new Error(`${label(target)} is not a <select>: open it with page_click and click the option.`);
	if (isDisabled(target)) throw new Error(`${label(target)} is disabled.`);
	const options = [...target.options].filter((each) => !each.disabled);
	const wanted = squash(option);
	const found = options.find((each) => each.value === option) ?? options.find((each) => squash(each.text) === wanted)
		?? options.find((each) => squash(each.text).toLowerCase() === wanted.toLowerCase());
	if (!found) {
		const [shown, more] = take(options.map((each) => squash(each.text)), OPTIONS_SHOWN);
		throw new Error(`${label(target)} has no option "${option}". Options: ${shown.join(" | ")}${more ? " | …" : ""}`);
	}
	target.focus({ preventScroll: true });
	found.selected = true;
	change(target);
	flashBox(topRect(target));
	return withReadback(`Selected "${squash(found.text)}" in ${label(target)}.`, readback(fieldValue(target), found.text));
}

function fileInputOf(target: Element): HTMLInputElement {
	if (isInput(target) && target.type === "file") return target;
	const controlled = target.localName === "label" ? (target as HTMLLabelElement).control : null;
	if (controlled && isInput(controlled) && controlled.type === "file") return controlled;
	for (const each of deepMatching(target, "input[type=file]")) if (isInput(each)) return each;
	throw new Error(`${label(target)} is not a file input: name the input, its label, or the element holding one.`);
}

function accepts(input: HTMLInputElement, file: Upload): boolean {
	const accept = input.accept.trim();
	if (!accept) return true;
	const extension = file.name.includes(".") ? `.${file.name.split(".").at(-1)!}`.toLowerCase() : "";
	const type = file.type.toLowerCase();
	return accept.split(",").some((part) => {
		const wanted = part.trim().toLowerCase();
		return wanted === extension || (wanted.endsWith("/*") && type.startsWith(wanted.slice(0, -1))) || type === wanted;
	});
}

export function upload({ ref, files }: { ref: string; files: Upload[] }): Performed {
	const input = fileInputOf(element(ref));
	if (isDisabled(input)) throw new Error(`${label(input)} is disabled.`);
	if (!input.multiple && files.length > 1) throw new Error(`${label(input)} takes a single file: pass just one.`);
	const win = own(input);
	const transfer = new win.DataTransfer();
	const missed = files.filter((file) => !accepts(input, file)).map((file) => file.name);
	for (const file of files) transfer.items.add(new win.File([blobPart(file.data)], file.name, { type: file.type }));
	input.files = transfer.files;
	change(input);
	flashBox(topRect(input));
	return {
		detail:
			`Attached ${files.map((file) => file.name).join(", ")} to ${label(input)}.` +
			(missed.length ? ` ${missed.join(", ")} do not match accept="${input.accept}".` : ""),
	};
}
