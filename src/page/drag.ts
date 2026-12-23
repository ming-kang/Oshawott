import type { Point, Spot } from "../contracts/page.ts";
import { bringIntoView, centerInView, hitAt, inViewport, label, middleOf, pressPoint } from "./aim.ts";
import { HOVER, point } from "./events.ts";
import { flashBox } from "./highlight.ts";
import { element, own, topRect } from "./tree.ts";

function ends(from: Spot, to: Spot) {
	const source = "ref" in from ? element(from.ref) : undefined;
	const target = "ref" in to ? element(to.ref) : undefined;
	if (source) centerInView(source);
	if (target && !inViewport(middleOf(target))) bringIntoView(target);
	const at = "ref" in from ? pressPoint(source!) ?? middleOf(source!) : from;
	const dropAt = "ref" in to ? pressPoint(target!) ?? middleOf(target!) : to;
	if (!inViewport(at) || !inViewport(dropAt)) {
		throw new Error("Both ends of the drag must be on screen together: scroll so they are, or drag in steps.");
	}
	return { source: source ?? hitAt(at).element, target: target ?? hitAt(dropAt).element, from: at, to: dropAt };
}

function local(target: Element, spot: Point): Point {
	const top = topRect(target);
	const box = target.getBoundingClientRect();
	return { x: spot.x - top.x + box.left, y: spot.y - top.y + box.top };
}

/** Whether the target took what a draggable source carried; sources that are not draggable follow the pointer events alone. */
function dragWithEvents(source: Element, target: Element, from: Point, to: Point): boolean {
	const at = local(source, from);
	const dropAt = local(target, to);
	point(source, HOVER, { at });
	point(source, ["pointerdown", "mousedown"], { at, buttons: 1 });
	const draggable = source.closest("[draggable=true], a[href], img");
	const transfer = new (own(source).DataTransfer)();
	const fire = (each: Element, type: string, spot: Point) => each.dispatchEvent(new (own(each).DragEvent)(type, {
		bubbles: true, cancelable: true, composed: true, clientX: spot.x, clientY: spot.y, dataTransfer: transfer,
	}));
	const started = draggable !== null && fire(draggable, "dragstart", at);
	let accepted = false;
	point(target, ["pointerover", "mouseover", "pointermove", "mousemove"], { at: dropAt, buttons: 1 });
	if (started) {
		fire(target, "dragenter", dropAt);
		// A drop target cancels dragover to accept the drop.
		accepted = !fire(target, "dragover", dropAt);
		if (accepted) fire(target, "drop", dropAt);
		fire(draggable, "dragend", at);
	}
	point(target, ["pointerup", "mouseup"], { at: dropAt });
	return !started || accepted;
}

export function drag(args: { from: Spot; to: Spot; native: boolean }) {
	const { source, target, from, to } = ends(args.from, args.to);
	flashBox(topRect(source));
	flashBox(topRect(target));
	const detail = `Dragged ${label(source)} to ${label(target)}.`;
	if (args.native) return { aim: { detail, from, to } };
	return { done: { detail: dragWithEvents(source, target, from, to) ? detail : `${detail} The target did not take the drop.` } };
}
