import type { PageElement } from "../contracts/page.ts";

const CHOSEN = new Set(["tab", "option", "treeitem", "row", "gridcell"]);

function checkedWord(role: string, checked: boolean): string {
	if (CHOSEN.has(role)) return checked ? " selected" : "";
	return checked ? " checked" : " unchecked";
}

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
