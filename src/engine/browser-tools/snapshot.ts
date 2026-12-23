import type { Outline, Snapshot } from "../../contracts/page.ts";
import { LIMITS } from "../../contracts/page-limits.ts";
import { cut, sized, squash, take } from "../../lib/text.ts";

export const SNAPSHOT_CHARS = 30_000;
export const MAX_SNAPSHOT_CHARS = 200_000;
const AROUND = 2;
const REF = /\[([a-z]+[1-9]\d*)\]/g;

export interface SnapshotWindow {
	readonly find?: string | undefined;
	readonly textOffset?: number | undefined;
	readonly maxChars?: number | undefined;
}

/** The lines `text` is in, each with a few around it, and `…` where others were left out. */
function linesAround(lines: readonly string[], text: string): { lines: string[]; matched: number } {
	const wanted = squash(text).toLowerCase();
	const hits = lines.flatMap((line, index) => (squash(line).toLowerCase().includes(wanted) ? [index] : []));
	const kept = new Set(hits.flatMap((hit) => Array.from({ length: 2 * AROUND + 1 }, (_, step) => hit - AROUND + step)));
	const found: string[] = [];
	let skipped = false;
	for (const [index, line] of lines.entries()) {
		if (kept.has(index)) {
			if (skipped && found.length) found.push("…");
			found.push(line);
			skipped = false;
		} else skipped = true;
	}
	return { lines: found, matched: hits.length };
}

/** The part of the page's outline that was asked for, cut between lines. */
export function snapshotOf(outline: Outline, { find, textOffset = 0, maxChars }: SnapshotWindow): Snapshot {
	const found = find === undefined ? undefined : linesAround(outline.lines, find);
	const text = (found?.lines ?? outline.lines).join("\n");
	let [shown, truncated] = cut(text.slice(textOffset), sized(maxChars, SNAPSHOT_CHARS, MAX_SNAPSHOT_CHARS));
	if (truncated) shown = shown.slice(0, shown.lastIndexOf("\n") + 1) || shown;
	const named = found && new Set([...text.matchAll(REF)].map(([, ref]) => ref));
	const [elements, elementsTruncated] = take(named ? outline.elements.filter(({ ref }) => named.has(ref)) : outline.elements, LIMITS.snapshotElements);
	return {
		url: outline.url, title: outline.title, viewport: outline.viewport,
		text: shown, textOffset, totalChars: text.length, truncated: truncated || outline.truncated,
		elements, elementsTruncated: elementsTruncated || outline.truncated,
		...(found ? { matched: found.matched } : {}),
	};
}
