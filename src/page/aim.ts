import type { Point } from "../contracts/page.ts";
import { atPoint, inputType, isSelect, nameOf, parentOf, roleOf, topRect } from "./tree.ts";

/** Inputs a trusted press opens a browser-drawn picker for, which nothing here could close again. */
const PICKERS = new Set(["date", "datetime-local", "month", "week", "time", "color", "file"]);
const PRESS_SHARES = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const;

export const label = (target: Element) => `${roleOf(target)} "${nameOf(target)}"`;

export const centerInView = (target: Element) => target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
export const bringIntoView = (target: Element) => target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });

export const inViewport = ({ x, y }: Point) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;

export function middleOf(target: Element): Point {
	const box = topRect(target);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function nativeWidget(target: Element): boolean {
	if (isSelect(target) || target.closest("select")) return true;
	const type = inputType(target);
	if (type !== undefined && PICKERS.has(type)) return true;
	const control = target.localName === "label" ? (target as HTMLLabelElement).control : null;
	return control !== null && nativeWidget(control);
}

function reaches(target: Element, hit: Element): boolean {
	for (let at: Element | null = hit; at; at = parentOf(at)) if (at === target) return true;
	return false;
}

/** Where a trusted press on `target` lands on it; undefined where something covers it everywhere. */
export function pressPoint(target: Element): Point | undefined {
	const box = topRect(target);
	return PRESS_SHARES.map(([x, y]) => ({ x: box.x + box.width * x, y: box.y + box.height * y })).find((at) => {
		const hit = inViewport(at) && atPoint(at.x, at.y);
		return hit && reaches(target, hit.element);
	});
}

export function hitAt({ x, y }: Point) {
	if (!inViewport({ x, y })) throw new Error(`The point (${x}, ${y}) is outside the ${innerWidth}×${innerHeight} viewport.`);
	const found = atPoint(x, y);
	if (!found) throw new Error(`Nothing is at (${x}, ${y}).`);
	return found;
}
