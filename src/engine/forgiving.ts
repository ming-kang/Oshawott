import type { ToolRegistration } from "@earendil-works/pi-durable";

type Args = Record<string, unknown>;
type Tool = ToolRegistration<any, any, any>;

const ALIASES: Record<string, Record<string, string>> = {
	page_snapshot: { limit: "maxChars", offset: "textOffset" },
	page_type: { ref: "at" },
	page_select: { ref: "at", value: "option" },
	page_press: { ref: "at" },
	page_upload: { ref: "at" },
	read_text: { maxChars: "limit" },
};
const HINTS: Record<string, Record<string, string>> = {
	page_wait: { timeout: "Pass timeoutMs, in milliseconds." },
	tab_close: { tabId: "Pass tabId as a number from tabs_list or tab_open (field tabId, not id); omitting it never closes the current tab." },
	tab_activate: { tabId: "Pass tabId as a number from tabs_list or tab_open (field tabId, not id)." },
};
const PLACES = new Set(["at", "ref", "from", "to"]);
const ZERO_MEANS_OMITTED = new Set(["tabId", "pixels", "count"]);
const EMPTY_DIFFERS_FROM_OMITTED = new Set(["at", "text"]);

function placeOf(value: unknown): unknown {
	if (typeof value === "string") return /^\s*\[([a-z]+\d+)\]\s*$/.exec(value)?.[1] ?? value;
	if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
	const { x, y } = value as Args;
	return typeof x === "number" && typeof y === "number" ? [x, y] : value;
}

const isFiller = (name: string, value: unknown) =>
	value === null || value === "" || (Array.isArray(value) && !value.length) || (value === 0 && ZERO_MEANS_OMITTED.has(name));

export function forgiving<T extends Tool>(tool: T): T {
	const { properties = {}, required = [] } = tool.parameters as { properties?: Args; required?: readonly string[] };
	const aliases = ALIASES[tool.name] ?? {};
	const prepareArguments = (given: unknown) => {
		const args = tool.prepareArguments ? tool.prepareArguments(given) as unknown : given;
		if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
		const read: Args = {};
		const unknown: string[] = [];
		for (const [name, value] of Object.entries(args)) {
			const known = Object.hasOwn(properties, name) ? name : aliases[name];
			if (value === undefined || (known !== name && known !== undefined && Object.hasOwn(args, known))) continue;
			if (known === undefined) {
				unknown.push(name);
				continue;
			}
			const mayFill = !required.includes(known) && (tool.replay === "safe" || !EMPTY_DIFFERS_FROM_OMITTED.has(known));
			if (!mayFill || !isFiller(known, value)) read[known] = PLACES.has(known) ? placeOf(value) : value;
		}
		const missing = required.filter((name) => !Object.hasOwn(read, name));
		if (unknown.length || missing.length) {
			const names = Object.keys(properties).map((name) => required.includes(name) ? `${name} (required)` : name);
			const wrong = unknown.length ? `has no argument ${unknown.join(", ")}` : `needs ${missing.join(", ")}`;
			const hints = [...unknown, ...missing].flatMap((name) => HINTS[tool.name]?.[name] ?? []);
			throw new Error([`${tool.name} ${wrong}. It takes ${names.join(", ") || "none"}.`, ...hints].join(" "));
		}
		return read;
	};
	return { ...tool, prepareArguments } as T;
}
