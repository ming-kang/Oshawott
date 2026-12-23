import { LIMITS } from "../contracts/page-limits.ts";
import { clip, squash } from "../lib/text.ts";

export function take<T>(items: readonly T[], max: number): [T[], boolean] {
	return [items.slice(0, max), items.length > max];
}

export function takeWhere<T>(items: Iterable<T>, keep: (item: T) => boolean, max: number): [T[], boolean] {
	const kept: T[] = [];
	for (const item of items) {
		if (!keep(item)) continue;
		if (kept.length === max) return [kept, true];
		kept.push(item);
	}
	return [kept, false];
}

export const RAW_ROWS = LIMITS.rows + 2;
export const RAW_CELLS = LIMITS.columns + 1;

export interface RawRow {
	readonly header: boolean;
	readonly cells: readonly string[];
}

interface Grid {
	headers: string[];
	rows: string[][];
	truncated: boolean;
}

export function shapeGrid(raw: readonly RawRow[]): Grid {
	let truncated = false;
	const cells = (row: RawRow) => {
		const [kept, more] = take(row.cells, LIMITS.columns);
		truncated ||= more;
		return kept.map((cell) => {
			const text = squash(cell);
			truncated ||= text.length > LIMITS.cell;
			return clip(text, LIMITS.cell);
		});
	};
	const [first, ...rest] = raw;
	const headers = first?.header ? cells(first) : [];
	const [body, more] = take(first?.header ? rest : raw, LIMITS.rows);
	truncated ||= more;
	return { headers, rows: body.map(cells), truncated };
}
