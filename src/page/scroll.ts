import type { Spot } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { clip, squash } from "../lib/text.ts";
import { sleep } from "../lib/time.ts";
import { bringIntoView, centerInView, hitAt, middleOf, pressPoint } from "./aim.ts";
import { flashBox } from "./highlight.ts";
import { atPoint, element, foreignFrame, label, own, parentOf, ref as refOf, roleOf, topRect } from "./tree.ts";

const SCREENFUL = 0.8;
const REST_STEP_MS = 50;
const REST_MS = 1_000;

function scrollable(container: Element): boolean {
	if (container.scrollHeight - container.clientHeight < 1) return false;
	return container === container.ownerDocument.scrollingElement || /^(auto|scroll|overlay)$/.test(own(container).getComputedStyle(container).overflowY);
}

export function scrollChain(start: Element): Element[] {
	const chain: Element[] = [];
	for (let at: Element | null = start; at; at = parentOf(at)) if (scrollable(at)) chain.push(at);
	const page = document.scrollingElement ?? document.documentElement;
	if (!chain.includes(page)) chain.push(page);
	return chain;
}

const canMove = (container: Element, deltaY: number) =>
	deltaY > 0 ? container.scrollTop + container.clientHeight < container.scrollHeight - 1 : container.scrollTop > 0;

/** Scrolls on by a screenful, or as far as brings `last` to the top; whether anything moved. */
export function scrollPast(last: Element): boolean {
	const scroller = scrollChain(last).find((container) => canMove(container, 1));
	if (!scroller) return false;
	const whole = scroller === scroller.ownerDocument.scrollingElement;
	const top = whole ? 0 : scroller.getBoundingClientRect().top;
	const before = scroller.scrollTop;
	scroller.scrollBy({ top: Math.max(last.getBoundingClientRect().top - top, scroller.clientHeight * SCREENFUL), behavior: "instant" });
	// A hidden tab scrolls without telling the page.
	if (document.hidden) (whole ? scroller.ownerDocument : scroller).dispatchEvent(new Event("scroll", { bubbles: whole }));
	return scroller.scrollTop > before;
}

function scrollerName(container: Element): string {
	if (container === document.scrollingElement || container === document.documentElement) return "the page";
	const frame = container === container.ownerDocument.scrollingElement ? container.ownerDocument.defaultView?.frameElement : null;
	const named = frame ?? container;
	const name = squash(named.getAttribute("aria-label") ?? named.getAttribute("title") ?? "");
	return `${frame ? "the frame" : roleOf(named)}${name ? ` "${clip(name, LIMITS.name)}"` : ""} (${refOf(named)})`;
}

function scrollLine(container: Element, moved: number): string {
	const max = Math.round(Math.max(0, container.scrollHeight - container.clientHeight));
	const top = Math.round(container.scrollTop);
	const where = top >= max - 1 ? "the bottom" : top <= 0 ? "the top" : `${top} of ${max} px`;
	const what = scrollerName(container);
	if (moved === 0) return `Nothing scrolled: ${what} is at ${where}.`;
	return `Scrolled ${what} ${moved > 0 ? "down" : "up"} ${Math.abs(moved)} px, to ${where}.`;
}

/** What a native wheel may move, noted before it turns: the page cannot see where it landed. */
export class Wheel {
	readonly #tops: readonly (readonly [Element, number])[];
	readonly #deltaY: number;
	readonly #foreign: boolean;

	constructor(chain: readonly Element[], deltaY: number, foreign: boolean) {
		this.#tops = chain.map((container) => [container, container.scrollTop]);
		this.#deltaY = deltaY;
		this.#foreign = foreign;
	}

	async report(): Promise<string> {
		await this.#rest();
		const moved = this.#tops.find(([container, top]) => Math.round(container.scrollTop) !== Math.round(top));
		if (moved) return scrollLine(moved[0], Math.round(moved[0].scrollTop - moved[1]));
		if (this.#foreign) return "The wheel turned over a frame from another site: what it scrolled there cannot be read.";
		return this.#tops.some(([container]) => canMove(container, this.#deltaY))
			? "Nothing scrolled where the wheel turned: the page may use the wheel otherwise, as a map zooms."
			: scrollLine(this.#tops.at(-1)![0], 0);
	}

	/** The browser may still be animating the scroll. */
	async #rest() {
		const positions = () => this.#tops.map(([container]) => Math.round(container.scrollTop)).join();
		for (let last = positions(), waited = 0; waited < REST_MS; waited += REST_STEP_MS) {
			await sleep(REST_STEP_MS);
			const now = positions();
			if (now === last) return;
			last = now;
		}
	}
}

export function scroll({ at: spot, pixels, native }: { at?: Spot; pixels?: number; native: boolean }, receipt: { wheel?: Wheel }) {
	const target = spot && "ref" in spot ? element(spot.ref) : undefined;
	const hit = spot && "x" in spot ? hitAt(spot).element : undefined;
	if (target && pixels === undefined) {
		centerInView(target);
		flashBox(topRect(target));
		return { done: { detail: `Scrolled ${label(target)} into view.` } };
	}
	const deltaY = pixels ?? Math.round(innerHeight * SCREENFUL);
	if (deltaY === 0) return { done: { detail: "Nothing scrolled: `pixels` is 0." } };
	if (target) bringIntoView(target);
	const middle = target ? middleOf(target) : spot && "x" in spot ? spot : { x: innerWidth / 2, y: innerHeight / 2 };
	const at = (target && pressPoint(target)) ?? { x: Math.min(Math.max(middle.x, 1), innerWidth - 1), y: Math.min(Math.max(middle.y, 1), innerHeight - 1) };
	const start = target ?? hit ?? atPoint(at.x, at.y)?.element ?? document.documentElement;
	const chain = scrollChain(start);
	if (native) {
		receipt.wheel = new Wheel(chain, deltaY, foreignFrame(start));
		return { aim: { at, deltaY } };
	}
	const scroller = chain.find((container) => canMove(container, deltaY)) ?? chain.at(-1)!;
	const before = scroller.scrollTop;
	scroller.scrollBy({ top: deltaY, behavior: "instant" });
	return { done: { detail: scrollLine(scroller, scroller.scrollTop - before) } };
}
