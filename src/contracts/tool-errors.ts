import type { JsonValue } from "@earendil-works/chord/json";
import { arr, bool, int, map, obj, oneOf, opt, type Static, str, uncheckedAs } from "../lib/chord.ts";

export const ToolErrorKind = oneOf("unexpected", "expected");
export type ToolErrorKind = Static<typeof ToolErrorKind>;

export const ToolError = obj({
	at: int(),
	tool: str(),
	code: str(),
	/** `expected`: an ordinary miss such as a selector matching nothing; `unexpected`: a failure worth investigating. */
	kind: ToolErrorKind,
	message: str(),
	script: opt(bool()),
	/** The enclosing script ended uncaught on this same failure (recorded once, not again as a `codemode` error). */
	scriptAborted: opt(bool()),
	/** Anonymized chat label assigned at export (`c1`, `c2`), to spot same-conversation retry loops. */
	chat: opt(str()),
	exitCode: opt(int()),
	line: opt(int()),
	/** Redacted bash output tail or script source around the error; quoted spans and input strings removed. */
	snippet: opt(str()),
	model: opt(str()),
	arguments: uncheckedAs<{ [name: string]: JsonValue }>(map({})),
	/** Character lengths of omitted string arguments (`code`, `command`, `text`, `url`, …). */
	sizes: opt(map(int())),
});
export type ToolError = Static<typeof ToolError>;

export const ToolErrorReport = obj({
	/** Also counts the errors no longer kept. */
	total: int(),
	summary: arr(obj({
		key: str(), tool: str(), code: str(), kind: ToolErrorKind, message: str(),
		count: int(), first: int(), last: int(), chats: int(), exitCode: opt(int()),
	})),
	errors: arr(ToolError),
});
export type ToolErrorReport = Static<typeof ToolErrorReport>;
