import type { JsonValue } from "@earendil-works/chord/json";
import { arr, bool, int, map, obj, opt, type Static, str, uncheckedAs } from "../lib/chord.ts";

export const ToolError = obj({
	at: int(),
	tool: str(),
	code: str(),
	message: str(),
	script: opt(bool()),
	model: opt(str()),
	arguments: uncheckedAs<{ [name: string]: JsonValue }>(map({})),
});
export type ToolError = Static<typeof ToolError>;

export const ToolErrorReport = obj({
	/** Also counts the errors no longer kept. */
	total: int(),
	summary: arr(obj({ tool: str(), code: str(), message: str(), count: int(), last: int() })),
	errors: arr(ToolError),
});
export type ToolErrorReport = Static<typeof ToolErrorReport>;
