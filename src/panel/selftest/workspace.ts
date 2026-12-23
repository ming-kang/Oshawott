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
	try {
		click("#workspace-tab");
		choose(new File(["first"], "direct.txt"));
		await listed("direct.txt");
		choose(new File(["second"], "direct.txt"));
		(await until(() => document.querySelector<HTMLElement>(".confirm-alternative"))).click();
		await listed("direct (2).txt");
		const kept = [(await openFile("direct.txt")).textContent, (await closeFile(), await openFile("direct (2).txt")).textContent];
		await closeFile();
		step("an upload with a taken name asks, and can keep both files", kept.join() === "first,second", kept.join());

	} catch (error) {
		step("workspace browser self-test", false, String(error));
	}
	click("#chat-tab");
	return steps;
}
