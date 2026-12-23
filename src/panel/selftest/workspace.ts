import { click, until } from "./dom.ts";

type Step = { name: string; ok: boolean; detail?: string };

const entry = (path: string) => `#entries .entry[data-path="/workspace/${path}"]`;
const listed = (path: string) => until(() => document.querySelector<HTMLElement>(entry(path)));
const sheetClosed = () => until(() => !document.querySelector("#file"));

export async function openFile(path: string): Promise<HTMLElement> {
	await listed(path);
	click(`${entry(path)} .entry-main`);
	return until(() => document.querySelector<HTMLElement>('#file .file-preview:not([data-status="loading"])'));
}

export async function closeFile() {
	click("#file-back");
	await sheetClosed();
}

function choose(...files: File[]) {
	const transfer = new DataTransfer();
	for (const file of files) transfer.items.add(file);
	const picker = document.querySelector<HTMLInputElement>("#upload-files")!;
	picker.files = transfer.files;
	picker.dispatchEvent(new Event("change", { bubbles: true }));
}

export async function testWorkspace(): Promise<Step[]> {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail?: string) => steps.push({ name, ok, ...(detail ? { detail } : {}) });
	const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
	try {
		click("#workspace-tab");
		// Larger than what stays in IndexedDB.
		const lines = Array.from({ length: 40_000 }, (_, i) => `${i},${i % 7}`).join("\n");
		choose(new File([`${lines}\n`], "numbers 数字.csv"), new File(["first"], "direct.txt"));
		await listed("numbers 数字.csv");
		await listed("direct.txt");
		choose(new File(["second"], "direct.txt"));
		(await until(() => document.querySelector<HTMLElement>(".confirm-alternative"))).click();
		await listed("direct (2).txt");
		const kept = [(await openFile("direct.txt")).textContent, (await closeFile(), await openFile("direct (2).txt")).textContent];
		await closeFile();
		step("an upload with a taken name asks, and can keep both files", kept.join() === "first,second", kept.join());

		click("#chat-tab");
		prompt.value = `$ awk -F, '$2 == 3' "numbers 数字.csv" | wc -l > threes.txt; sha256sum "numbers 数字.csv" | cut -c1-64`;
		prompt.dispatchEvent(new Event("input", { bubbles: true }));
		await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
		click("#send");
		const card = await until(() => document.body.dataset.busy === "false"
			&& document.querySelector<HTMLDetailsElement>('.tool[data-tool="bash"]:is([data-status="done"], [data-status="error"])'), 30_000);
		card.open = true;
		const printed = (await until(() => card.querySelector(".tool-raw-pre")?.textContent)).trim();
		const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${lines}\n`)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		click("#workspace-tab");
		const threes = (await openFile("threes.txt")).textContent?.trim();
		step("bash runs in a Worker, reads an uploaded file and saves another", printed === digest && threes === "5714", `${threes} lines; ${printed}`);
		await closeFile();
	} catch (error) {
		step("workspace browser self-test", false, String(error));
	}
	if (document.body.dataset.view !== "chat") click("#chat-tab");
	return steps;
}
