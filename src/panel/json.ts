export function prettyJson(text: string): string | undefined {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return undefined;
	}
}

export function prettyJsonValue(value: unknown): string {
	if (typeof value === "string") return prettyJson(value) ?? value;
	return JSON.stringify(value, null, 2);
}
