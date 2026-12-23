import { ext } from "../../platform/webext.ts";
import { click, input, until } from "./dom.ts";

async function visit(tabId: number, url: string) {
	await ext.tabs.update(tabId, { url });
	await until(async () => {
		const tab = await ext.tabs.get(tabId);
		return tab.url === url && tab.status === "complete";
	});
}

async function outputOf(tool: string): Promise<string> {
	const card = await until(() => document.body.dataset.busy === "false" && document.querySelector<HTMLDetailsElement>(`.tool[data-tool="${tool}"]`), 20_000);
	card.open = true;
	(await until(() => card.querySelector<HTMLButtonElement>(".tool-toggle"))).click();
	return until(() => [...card.querySelectorAll(".tool-raw-pre")].at(-1)?.textContent);
}

/** The demo model clicks the first button of the page's snapshot, here in a frame from another site, below the fold of both. */
export async function testFramedPage(origin: string) {
	const { id, url } = (await ext.tabs.query({})).find((tab) => tab.url?.startsWith(origin))!;
	try {
		await visit(id!, new URL("framed", origin.replace(/\/?$/, "/")).href);
		click("#new-chat");
		input("#prompt", "Click the button");
		await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
		click("#send");
		const clicked = await outputOf("page_click");
		const seen = await outputOf("page_snapshot");
		return [
			{ name: "page_snapshot reads a frame from another site in place", ok: /frame http:\/\/localhost.* at \[.*:\n {2}Checkout words\n {2}button "Pay now" \[[a-z]+\d+\]\nNot paid/.test(seen), detail: seen },
			{ name: "page_click on its ref lands in the frame, and the receipt tells what changed there and around it", ok: /New on the page:\n {2}Paid by a (trusted|scripted) press\n(.*\n)*? {2}Thank you/.test(clicked), detail: clicked },
		];
	} finally {
		await visit(id!, url!);
	}
}
