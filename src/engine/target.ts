import type { TargetState } from "./docs.ts";

export function bindOrigin(doc: TargetState, origin: string | undefined): void {
	doc.origin = origin;
}

export function retarget(doc: TargetState, tabId: number | null, origin: string | undefined): void {
	doc.tabId = tabId;
	doc.origin = origin;
}

export function recordOpened(doc: TargetState, tabs: { tabId: number; session: string }[], groupId?: number): void {
	doc.opened = [...doc.opened, ...tabs];
	if (groupId !== undefined) doc.groupId = groupId;
}

export function forgetTab(doc: TargetState, tabId: number): void {
	doc.opened = doc.opened.filter((item) => item.tabId !== tabId);
	if (doc.tabId === tabId) retarget(doc, null, undefined);
}
