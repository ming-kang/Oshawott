import type { Modifiers, MouseButton } from "../contracts/browser.ts";
import type { Point } from "../contracts/page.ts";
import { pressedKey } from "../lib/keys.ts";
import { CAPTIONED, inputType, isAnchor, isButton, isHtml, isInput, realmOf } from "./tree.ts";

interface Press {
	button?: number;
	buttons?: number;
	detail?: number;
	at?: Point | undefined;
	modifiers?: Modifiers;
}

export const HOVER = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"];

const modifierFlags = (modifiers: Modifiers) => ({
	altKey: modifiers.includes("Alt"), ctrlKey: modifiers.includes("Control"),
	metaKey: modifiers.includes("Meta"), shiftKey: modifiers.includes("Shift"),
});

export function center(target: Element): Point {
	const rect = target.getBoundingClientRect();
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

export function point(target: Element, kinds: readonly string[], { button = 0, buttons = 0, detail = 1, at = center(target), modifiers = [] }: Press = {}): boolean {
	const win = realmOf(target);
	const init = {
		cancelable: true, composed: true, view: win, button, buttons, detail,
		clientX: at.x, clientY: at.y, ...modifierFlags(modifiers),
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

export function key(target: Element, name: string, modifiers: Modifiers = []): boolean {
	const win = realmOf(target);
	const definition = pressedKey(name, modifiers);
	const init = {
		key: definition.key, code: definition.code, keyCode: definition.keyCode,
		bubbles: true, cancelable: true, composed: true, view: win, ...modifierFlags(modifiers),
	};
	const down = target.dispatchEvent(new win.KeyboardEvent("keydown", init));
	const pressed = down && (definition.key.length > 1 && definition.key !== "Enter" || target.dispatchEvent(new win.KeyboardEvent("keypress", init)));
	target.dispatchEvent(new win.KeyboardEvent("keyup", init));
	return pressed;
}

export function activate(target: Element, name: string) {
	if (name !== "Enter" && name !== " ") return;
	const type = inputType(target);
	const toggle = type === "checkbox" || type === "radio";
	const button = isButton(target) || isAnchor(target) || target.tagName === "SUMMARY"
		|| (type !== undefined && CAPTIONED.has(type)) || target.getAttribute("role") === "button";
	if (button || (toggle && name === " ")) {
		if (isHtml(target)) target.click();
	} else if (name === "Enter" && isInput(target)) target.form?.requestSubmit();
}

export function change(target: Element) {
	const win = realmOf(target);
	target.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
	target.dispatchEvent(new win.Event("change", { bubbles: true }));
}

export const BUTTONS: Record<MouseButton, { button: number; buttons: number }> = {
	left: { button: 0, buttons: 1 }, right: { button: 2, buttons: 2 }, middle: { button: 1, buttons: 4 },
};
