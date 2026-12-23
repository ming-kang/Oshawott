import type { JsonValue } from "@earendil-works/chord/json";
import { arr, bool, int, map, obj, opt, type Static, str, uncheckedAs } from "../lib/chord.ts";

export const ToolError = obj({
	at: int(),
	tool: str(),
	/** Durable's diagnostic code, or `script_error` for a script that failed itself. */
	code: str(),
	message: str(),
	/** Called by a script, not by the model itself. */
	script: opt(bool()),
	model: opt(str()),
	/** What was passed, with the text left out. */
	arguments: uncheckedAs<{ [name: string]: JsonValue }>(map({})),
});
export type ToolError = Static<typeof ToolError>;

export const ToolErrorReport = obj({
	/** Also counts the errors that are no longer kept. */
	total: int(),
	/** The kept errors, those that differ only in refs, numbers or quoted text taken together. */
	summary: arr(obj({ tool: str(), code: str(), message: str(), count: int(), last: int() })),
	errors: arr(ToolError),
});
export type ToolErrorReport = Static<typeof ToolErrorReport>;
