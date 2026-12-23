import type { ToolRegistration } from "@earendil-works/pi-durable";

type Args = Record<string, unknown>;
type Tool = ToolRegistration<any, any, any>;

/** Names models carry over from a neighbouring tool, or from other browser drivers, for what a tool calls otherwise. */
const ALIASES: Record<string, Record<string, string>> = {
	page_snapshot: { limit: "maxChars", offset: "textOffset" },
	page_type: { at: "ref" },
	page_select: { at: "ref", value: "option" },
	page_press: { at: "ref" },
	page_upload: { at: "ref" },
	page_wait: { timeout: "timeoutMs" },
	read_text: { maxChars: "limit" },
};
const PLACES = new Set(["at", "ref", "from", "to"]);
/** Where 0 can only stand for an argument left out. */
const NEVER_ZERO = new Set(["tabId", "pixels", "count"]);
/** Left out, these make an action land on whatever has the focus, or accept a prompt's default: too much to infer from "". */
const TELLING = new Set(["ref", "text"]);

function placeOf(value: unknown): unknown {
	if (typeof value === "string") return /^\s*\[([a-z]+\d+)\]\s*$/.exec(value)?.[1] ?? value;
	if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
	const { x, y } = value as Args;
	return typeof x === "number" && typeof y === "number" ? [x, y] : value;
}

const isFiller = (name: string, value: unknown) =>
	value === null || value === "" || (Array.isArray(value) && !value.length) || (value === 0 && NEVER_ZERO.has(name));

/**
 * The tool, reading arguments as they were meant where that is plain: other names for the same thing, and values that models
 * fill optional arguments with. What is left unknown is refused with the names there are, so that the next call can be right.
 */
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
			const mayFill = !required.includes(known) && (tool.replay === "safe" || !TELLING.has(known));
			if (!mayFill || !isFiller(known, value)) read[known] = PLACES.has(known) ? placeOf(value) : value;
		}
		if (unknown.length) {
			const names = Object.keys(properties).map((name) => required.includes(name) ? `${name} (required)` : name);
			throw new Error(`${tool.name} has no argument ${unknown.join(", ")}. It takes ${names.join(", ") || "none"}.`);
		}
		return read;
	};
	return { ...tool, prepareArguments } as T;
}
