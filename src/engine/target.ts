import type { TargetState } from "./docs.ts";

/** The target tab stays; only the origin it is trusted on changes. */
export function bindOrigin(doc: TargetState, origin: string | undefined): void {
	doc.origin = origin;
}

/** Tab and origin move together; an undefined origin makes the next tool call bind the tab's current one. */
export function retarget(doc: TargetState, tabId: number | null, origin: string | undefined): void {
	doc.tabId = tabId;
	doc.origin = origin;
}

/** Tabs this chat now owns, and the group they join when one is known. */
export function recordOpened(doc: TargetState, tabs: { tabId: number; session: string }[], groupId?: number): void {
	doc.opened = [...doc.opened, ...tabs];
	if (groupId !== undefined) doc.groupId = groupId;
}

export function forgetTab(doc: TargetState, tabId: number): void {
	doc.opened = doc.opened.filter((item) => item.tabId !== tabId);
	if (doc.tabId === tabId) retarget(doc, null, undefined);
}
