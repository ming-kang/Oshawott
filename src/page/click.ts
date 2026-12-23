import type { Modifiers, MouseButton } from "../contracts/browser.ts";
import type { Point, Spot } from "../contracts/page.ts";
import { centerInView, hitAt, middleOf, nativeWidget, pressPoint } from "./aim.ts";
import { BUTTONS, center, HOVER, point } from "./events.ts";
import { flashBox, flashPoint } from "./highlight.ts";
import { actedOn, isDisabled, isHtml, label, own, tagOf, topRect } from "./tree.ts";

const CONTEXT_MENU_MS = 2_000;
const VERBS: Record<MouseButton, string> = { left: "Clicked", right: "Right-clicked", middle: "Middle-clicked" };

/** A trusted right press opens the browser's own menu unless the page draws one; nothing here could close it again. */
function guardContextMenu(target: Element) {
	for (const win of new Set<Window>([window, own(target)])) {
		const guard = (event: Event) => event.preventDefault();
		win.addEventListener("contextmenu", guard);
		setTimeout(() => win.removeEventListener("contextmenu", guard), CONTEXT_MENU_MS);
	}
}

function coveringElement(target: Element, { x, y }: Point): Element | undefined {
	const scope = target.getRootNode() as Document | ShadowRoot;
	const top = typeof scope.elementFromPoint === "function" ? scope.elementFromPoint(x, y) : document.elementFromPoint(x, y);
	return top !== null && top !== target && !target.contains(top) && !top.contains(target) ? top : undefined;
}

function clickOnce(target: Element) {
	if (isHtml(target)) target.click();
	else target.dispatchEvent(new (own(target).MouseEvent)("click", { bubbles: true, cancelable: true, composed: true }));
}

function pressSecondary(target: Element, button: "right" | "middle", press: { at: Point | undefined; modifiers: Modifiers }) {
	const { button: code, buttons } = BUTTONS[button];
	if (button === "right") point(target, HOVER, press);
	point(target, ["pointerdown", "mousedown"], { ...press, button: code, buttons });
	point(target, ["pointerup", "mouseup"], { ...press, button: code });
	point(target, [button === "right" ? "contextmenu" : "auxclick"], { ...press, button: code });
}

function pressPrimary(target: Element, count: number, press: { at: Point | undefined; modifiers: Modifiers }): Element | undefined {
	// Widgets that open on press (menus, comboboxes) listen for these, not for `click`.
	point(target, HOVER, press);
	let coveredBy: Element | undefined;
	for (let tap = 1; tap <= count; tap++) {
		const up = { ...press, detail: tap };
		if (point(target, ["pointerdown", "mousedown"], { ...up, buttons: 1 }) && isHtml(target)) target.focus({ preventScroll: true });
		point(target, ["pointerup", "mouseup"], up);
		if (tap === 1) {
			coveredBy = coveringElement(target, press.at ?? center(target));
			clickOnce(target);
			continue;
		}
		point(target, ["click"], up);
		if (tap === 2) point(target, ["dblclick"], up);
	}
	return coveredBy;
}

export function click({ at, button, count, modifiers, native }: { at: Spot; button: MouseButton; count: number; modifiers: Modifiers; native: boolean }) {
	const hit = "ref" in at ? undefined : hitAt(at);
	const target = "ref" in at ? actedOn(at.ref) : hit!.element;
	if (!hit) centerInView(target);
	if (isDisabled(target)) throw new Error(`${label(target)} is disabled.`);
	if ("ref" in at) flashBox(topRect(target));
	else flashPoint(at);
	const detail = `${VERBS[button]} ${label(target)}${button === "left" && count > 1 ? ` ${count} times` : ""}.`;
	const aimed = native && !nativeWidget(target) ? ("ref" in at ? pressPoint(target) : at) : undefined;
	if (aimed) {
		if (button === "right") guardContextMenu(target);
		return { aim: { detail, at: aimed } };
	}
	const press = { at: hit && { x: hit.localX, y: hit.localY }, modifiers };
	if (button !== "left") {
		pressSecondary(target, button, press);
		return { done: { detail } };
	}
	const coveredBy = pressPrimary(target, count, press);
	return { done: { detail: coveredBy ? `${detail} A ${tagOf(coveredBy)} element covers it: if nothing changed, deal with that one first.` : detail } };
}

export function hover({ at, native }: { at: Spot; native: boolean }) {
	const hit = "ref" in at ? undefined : hitAt(at);
	const target = "ref" in at ? actedOn(at.ref) : hit!.element;
	if (!hit) centerInView(target);
	if ("ref" in at) flashBox(topRect(target));
	else flashPoint(at);
	const detail = `Hovering ${label(target)}.`;
	if (native) return { aim: { detail, at: "ref" in at ? pressPoint(target) ?? middleOf(target) : at } };
	point(target, HOVER, { at: hit && { x: hit.localX, y: hit.localY } });
	return { done: { detail } };
}
