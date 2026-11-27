/** One-line JSON prettification shared by tool cards, tool views and file previews. */
export function prettyJson(text: string): string | undefined {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return undefined;
	}
}

/** Pretty-prints a parsed value; strings that hold JSON are expanded, other strings pass through. */
export function prettyJsonValue(value: unknown): string {
	if (typeof value === "string") return prettyJson(value) ?? value;
	return JSON.stringify(value, null, 2);
}
