import type { Frame } from "../../contracts/browser.ts";
import type { Inspection, Outline, OutlineArgs, Point, Spot } from "../../contracts/page.ts";
import { within } from "../../lib/time.ts";
import type { BrowserCall } from "./call.ts";
import { elementOf } from "./params.ts";

export const FRAME_MS = 3_000;
const MAX_FRAMES = 12;
const REFS = /^[a-z]+(?=\d)/;

/** A document and those around it, from the innermost out to the page itself. */
export type Frames = readonly [Frame, ...Frame[]];

const PAGE: Frame = { frameId: 0, path: "", url: "" };
export const PAGE_ONLY: Frames = [PAGE];

const inside = (inner: Frame, outer: Frame) => inner === outer || inner.path.startsWith(`${outer.path}.`);

/** The document `spots` are in: a ref tells its own, a point is in the page's viewport. */
export async function framesAt(call: BrowserCall, tabId: number, ...spots: (Spot | undefined)[]): Promise<Frames> {
	const given = spots.filter((spot) => spot !== undefined);
	const [refs, ...others] = new Set(given.flatMap((spot) => ("ref" in spot ? REFS.exec(spot.ref) ?? [] : [])));
	if (refs === undefined) return PAGE_ONLY;
	const apart = "The two places are in different frames, or a ref is from before its page loaded: take a new snapshot, or give both as points [x, y].";
	if (others.length) throw new Error(apart);
	const frames = await call.frames(tabId, refs);
	const own = frames.find((frame) => frame.refs === refs);
	if (!own || own.path === "") return PAGE_ONLY;
	if (given.some((spot) => !("ref" in spot))) throw new Error(apart);
	const around = frames.filter((frame) => frame !== own && frame.path !== "" && inside(own, frame));
	return [own, ...around.sort((a, b) => b.path.length - a.path.length), PAGE];
}

/** Where the innermost document's viewport begins in the page's; undefined when a press on one of `reach` would not land in it. */
export async function offsetOf(call: BrowserCall, tabId: number, frames: Frames, reach?: readonly Point[]): Promise<Point | undefined> {
	let [inner] = frames;
	let offset: Point = { x: 0, y: 0 };
	for (const outer of frames.slice(1)) {
		const { path } = inner;
		const points = reach?.map(({ x, y }) => ({ x: x + offset.x, y: y + offset.y }));
		const { x, y, covered } = await call.read({ tabId, frameId: outer.frameId }, (page, context) => page.frame({ path, reach: points }, context));
		if (covered) return undefined;
		offset = { x: x + offset.x, y: y + offset.y };
		inner = outer;
	}
	return offset;
}

/** The outline of the page or a part of it, with what the frames in it show below the lines that stand for them. */
export async function outlineOf(call: BrowserCall, tabId: number, args: OutlineArgs): Promise<Outline> {
	const [{ frameId }] = await framesAt(call, tabId, elementOf(args.ref));
	const whole = await call.read({ tabId, frameId }, (page, context) => page.outline(args, context));
	if (!whole.frames.length) return whole;
	const deadline = Date.now() + FRAME_MS;
	const soon = <T>(work: Promise<T>) => within(deadline - Date.now(), work.catch(() => undefined), () => undefined);
	const known = new Map((await soon(call.frames(tabId)))?.map((frame) => [frame.path, frame.frameId]));
	let left = MAX_FRAMES;
	const filled = async (outline: Outline): Promise<Outline> => {
		const inner = new Map<number, Outline>();
		await Promise.all(outline.frames.map(async ({ line, path }) => {
			const frameId = known.get(path);
			if (frameId === undefined || left-- <= 0) return;
			const found = await soon(call.read({ tabId, frameId }, (page, context) => page.outline({ links: args.links }, context)));
			if (found?.lines.length) inner.set(line, await filled(found));
		}));
		const shown = [...inner.values()];
		return {
			...outline,
			lines: outline.lines.flatMap((text, line) => {
				const found = inner.get(line);
				if (!found) return [text];
				const margin = `${/^ */.exec(text)![0]}  `;
				return [`${text}:`, ...found.lines.map((each) => margin + each)];
			}),
			elements: [...outline.elements, ...shown.flatMap(({ elements }) => elements)],
			truncated: outline.truncated || shown.some(({ truncated }) => truncated),
		};
	};
	return filled(whole);
}

/** What was inspected in a frame, with its boxes in the page's viewport. */
export async function inPage(call: BrowserCall, tabId: number, frames: Frames, found: Inspection): Promise<Inspection> {
	if (frames.length === 1 || !found.elements.some(({ box }) => box)) return found;
	const [offset, view] = await Promise.all([offsetOf(call, tabId, frames), call.read({ tabId, frameId: 0 }, (page, context) => page.viewport(context))]);
	const { x: dx, y: dy } = offset!;
	return {
		...found,
		elements: found.elements.map((element) => {
			if (!element.box) return element;
			const { width, height } = element.box;
			const [x, y] = [element.box.x + dx, element.box.y + dy];
			const inViewport = element.box.inViewport && x + width > 0 && y + height > 0 && x < view.width && y < view.height;
			return { ...element, box: { x, y, width, height, inViewport } };
		}),
	};
}
