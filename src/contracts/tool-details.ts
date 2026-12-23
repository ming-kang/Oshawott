import type { Dialog, Tab } from "./browser.ts";
import type { Inspection, PageElement } from "./page.ts";

export const TOOL_PREVIEW_CHARS = 12_000;

export type ToolDetails =
	/** `elements` only in chats from before the text named them in place. */
	| { kind: "page_snapshot"; url: string; title: string; text: string; elementCount: number; firstButtonRef?: string; elements?: PageElement[] }
	| ({ kind: "page_inspect"; previewTruncated?: true } & Inspection)
	| { kind: "page_wait"; ok: boolean; detail: string }
	| { kind: "page_extract"; url: string; matched: number; count: number; truncated?: true }
	| { kind: "page_action"; element: { role: string; name: string } }
	| { kind: "page_screenshot"; screenshot: { width: number; height: number }; savedTo?: string }
	| { kind: "page_dialog"; dialog: Dialog; accept: boolean }
	| { kind: "tab"; tab: Tab }
	| { kind: "tabs_list"; tabs: Tab[] }
	| { kind: "ls"; root: string; entries: { path: string; kind: "file" | "directory"; size: number }[]; limit?: number }
	| { kind: "write"; bytes: number }
	| { kind: "fetch"; http: { status: number; bytes: number }; headline: string; preview: string };

export function readToolDetails<K extends ToolDetails["kind"]>(value: unknown, kind: K): Extract<ToolDetails, { kind: K }> | undefined {
	return value !== null && typeof value === "object" && "kind" in value && value.kind === kind
		? value as Extract<ToolDetails, { kind: K }> : undefined;
}
