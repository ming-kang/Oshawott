import type { Point } from "../contracts/page.ts";
import { sleep } from "../lib/time.ts";
import { inViewport } from "./aim.ts";
import { scrollChain } from "./scroll.ts";
import { atPoint, deepMatching, own, topRect } from "./tree.ts";

const DRAW_MS = 100;

function frameAt(path: string): HTMLIFrameElement {
	const wanted = path.split(".").reduce<Window | undefined>((win, index) => win?.[Number(index)], window.top!);
	for (const each of deepMatching(document.documentElement, "iframe, frame")) {
		if (wanted !== undefined && (each as HTMLIFrameElement).contentWindow === wanted) return each as HTMLIFrameElement;
	}
	throw new Error("The frame is no longer on the page.");
}

/** The browser sends a press to a frame from another site by where that was last drawn. */
const drawn = () => Promise.race([new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))), sleep(DRAW_MS)]);

function contentOrigin(frame: HTMLIFrameElement): Point {
	const { x, y } = topRect(frame);
	const { paddingLeft, paddingTop } = own(frame).getComputedStyle(frame);
	return { x: x + frame.clientLeft + parseFloat(paddingLeft), y: y + frame.clientTop + parseFloat(paddingTop) };
}

/** What shows of a scroller, in top-viewport coordinates. */
function viewOf(scroller: Element): { y: number; height: number } {
	if (scroller !== scroller.ownerDocument.scrollingElement) return topRect(scroller);
	const around = scroller.ownerDocument.defaultView?.frameElement;
	return around ? topRect(around) : { y: 0, height: innerHeight };
}

export async function frame({ path, reach }: { path: string; reach?: Point[] }): Promise<Point & { covered?: boolean }> {
	const target = frameAt(path);
	if (!reach?.length) return contentOrigin(target);
	const lands = () => {
		const { x, y } = contentOrigin(target);
		return reach.map((point) => ({ x: x + point.x, y: y + point.y })).every((at) => inViewport(at) && atPoint(at.x, at.y)?.element === target);
	};
	await drawn();
	if (!lands()) {
		for (const scroller of scrollChain(target)) {
			const view = viewOf(scroller);
			scroller.scrollBy({ top: contentOrigin(target).y + reach[0]!.y - (view.y + view.height / 2), behavior: "instant" });
		}
		await drawn();
	}
	return { ...contentOrigin(target), ...(lands() ? {} : { covered: true }) };
}
