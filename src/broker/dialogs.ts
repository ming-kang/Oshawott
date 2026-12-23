import type { Dialog } from "../contracts/browser.ts";

export function dialogBlocks(dialog: Dialog): string {
	const asked = dialog.type === "beforeunload" ? "a question whether to leave the page" : `a ${dialog.type} dialog: “${dialog.message}”`;
	return `The page shows ${asked}. It is frozen until the dialog is answered: answer it with page_dialog first.`;
}
