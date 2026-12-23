export const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** At most `max` characters, never ending inside a surrogate pair, and whether that dropped any. */
export function cut(text: string, max: number): [string, boolean] {
	if (text.length <= max) return [text, false];
	const end = /[\uD800-\uDBFF]/.test(text[max - 1] ?? "") ? max - 1 : max;
	return [text.slice(0, end), true];
}

export const clip = (text: string, max: number) => text.length <= max ? text : `${cut(text, max - 1)[0]}…`;

export const take = <T>(items: readonly T[], max: number): [T[], boolean] => [items.slice(0, max), items.length > max];
