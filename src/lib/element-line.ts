import type { PageElement } from "../contracts/page.ts";

/** Roles whose `checked` state reads as a choice among siblings. */
const CHOSEN = new Set(["tab", "option", "treeitem", "row", "gridcell"]);

function checkedWord(role: string, checked: boolean): string {
	if (CHOSEN.has(role)) return checked ? " selected" : "";
	return checked ? " checked" : " unchecked";
}

/** An element as outlines and receipts write it. Without its ref, two readings of the page can be compared. */
export function elementLine({ ref, role, name, value, checked, disabled, expanded, href }: Omit<PageElement, "ref"> & { readonly ref?: string }): string {
	return role
		+ (name ? ` ${JSON.stringify(name)}` : "")
		+ (ref === undefined ? "" : ` [${ref}]`)
		+ (value === undefined ? "" : ` value=${JSON.stringify(value)}`)
		+ (checked === undefined ? "" : checkedWord(role, checked))
		+ (disabled ? " disabled" : "")
		+ (expanded === undefined ? "" : expanded ? " expanded" : " collapsed")
		+ (href === undefined ? "" : ` → ${href}`);
}
