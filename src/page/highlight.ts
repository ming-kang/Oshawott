import type { Point } from "../contracts/page.ts";
import { HIGHLIGHT_TAG } from "./tree.ts";

const RING = 28;
let root: ShadowRoot | undefined;

function highlightRoot(): ShadowRoot {
	if (!root?.host.isConnected) {
		const host = document.createElement(HIGHLIGHT_TAG);
		root = host.attachShadow({ mode: "closed" });
		document.documentElement.append(host);
	}
	return root;
}

function show(box: { x: number; y: number; width: number; height: number }, radius: string) {
	try {
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
		const mark = document.createElement("div");
		mark.style.cssText =
			`position:fixed;left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;` +
			"pointer-events:none;z-index:2147483647;border:2px solid #3b82f6;" +
			`border-radius:${radius};box-shadow:0 0 0 3px rgba(59,130,246,.35);` +
			`background:rgba(59,130,246,.08);${calm ? "" : "transition:opacity .3s ease .55s;"}`;
		highlightRoot().append(mark);
		setTimeout(() => { if (!calm) mark.style.opacity = "0"; }, 550);
		setTimeout(() => mark.remove(), 900);
	} catch {}
}

export const flashBox = (box: { x: number; y: number; width: number; height: number }) => show(box, "4px");
export const flashPoint = ({ x, y }: Point) => show({ x: x - RING / 2, y: y - RING / 2, width: RING, height: RING }, "50%");
