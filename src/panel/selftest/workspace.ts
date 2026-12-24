import { t } from "../i18n/index.ts";
import { click, input as setInput, until } from "./dom.ts";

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

		const currentName = () => document.querySelector("#workspace-path .folder-name")?.textContent;
		const makeFolder = async (name: string, relative: string) => {
			click("#new-folder");
			await until(() => document.querySelector(".rename-input"));
			setInput(".rename-input", name);
			click('.rename-form [data-action="save"]');
			await listed(relative);
			await until(() => !document.querySelector(".rename-input") || undefined);
		};
		const enterFolder = async (relative: string) => {
			await listed(relative);
			click(`${entry(relative)} .entry-main`);
			const expected = relative.slice(relative.lastIndexOf("/") + 1);
			await until(() => currentName() === expected || undefined);
		};
		const outer = "总结一下最近两天 Kimi 官号的动态 (version 2)";
		const middle = "资料与附件";
		const leaf = "深层目录";
		const midRel = `${outer}/${middle}`;
		const leafRel = `${midRel}/${leaf}`;
		const rootListTop = document.querySelector("#entries")!.getBoundingClientRect().top;
		await makeFolder(outer, outer);
		await enterFolder(outer);
		const folderListTop = document.querySelector("#entries")!.getBoundingClientRect().top;
		const barHeight = document.querySelector(".viewbar")!.getBoundingClientRect().height;
		step("a subfolder shows its location in the toolbar without moving the file list",
			Math.abs(folderListTop - rootListTop) < 1 && Math.abs(barHeight - 44) < 1
				&& currentName() === outer && !document.querySelector("#workspace-search") && !!document.querySelector("#workspace-up") && !!document.querySelector("#workspace-search-toggle"),
			`list top ${rootListTop} → ${folderListTop}, toolbar ${barHeight}px`);

		await makeFolder(middle, midRel);
		await enterFolder(midRel);
		await makeFolder(leaf, leafRel);
		await enterFolder(leafRel);
		choose(new File(["deep note"], "deep-note.txt"));
		await listed(`${leafRel}/deep-note.txt`);
		click("#workspace-path");
		await until(() => document.querySelector('.action-menu [data-action="folder-3"]'));
		const menuItems = [...document.querySelectorAll<HTMLElement>('.action-menu .menu-item')];
		const menuLabels = menuItems.map((item) => item.querySelector(".menu-item-name")?.textContent).join("\n");
		const menuTitles = menuItems.map((item) => item.getAttribute("title")).join("\n");
		const menuChecks = menuItems.map((item) => item.getAttribute("aria-checked")).join(",");
		const focusedCurrent = (document.activeElement as HTMLElement | null)?.dataset.action === "folder-3";
		click('[data-action="folder-1"]');
		await until(() => currentName() === outer && !document.querySelector(".action-menu") || undefined);
		step("the location menu lists every ancestor and jumps straight to one",
			menuLabels === [t("view.workspace"), outer, middle, leaf].join("\n")
				&& menuTitles === ["/workspace", `/workspace/${outer}`, `/workspace/${midRel}`, `/workspace/${leafRel}`].join("\n")
				&& menuChecks === "false,false,false,true" && focusedCurrent && currentName() === outer,
			`${menuLabels.replaceAll("\n", " / ")} [${menuChecks}]`);

		await enterFolder(midRel);
		await enterFolder(leafRel);
		const leafUpLabel = document.querySelector("#workspace-up")?.getAttribute("aria-label");
		click("#workspace-up");
		await until(() => currentName() === middle || undefined);
		const pathButton = document.querySelector<HTMLButtonElement>("#workspace-path")!;
		pathButton.focus();
		pathButton.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
		await until(() => currentName() === outer || undefined);
		step("the up button and Alt+Up move to the parent folder",
			leafUpLabel === t("workspace.upTo", middle) && currentName() === outer, `${leafUpLabel}; now ${currentName()}`);

		click("#workspace-search-toggle");
		const searchInput = await until(() => {
			const field = document.querySelector<HTMLInputElement>("#workspace-search");
			return field && document.activeElement === field ? field : undefined;
		});
		const searchChrome = searchInput.placeholder === t("workspace.searchAll") && !!document.querySelector("#workspace-search-cancel")
			&& !document.querySelector("#workspace-path") && !document.querySelector("#upload");
		setInput("#workspace-search", "deep-note.txt");
		await listed(`${leafRel}/deep-note.txt`);
		click(`${entry(`${leafRel}/deep-note.txt`)} [data-action="more"]`);
		const openFolder = await until(() => document.querySelector<HTMLElement>('.action-menu [data-action="open-folder"]'));
		const openFolderLabel = openFolder.querySelector(".menu-item-name")?.textContent;
		openFolder.click();
		await until(() => currentName() === leaf && !document.querySelector("#workspace-search") || undefined);
		await listed(`${leafRel}/deep-note.txt`);
		step("search in a subfolder covers the whole workspace and opens a match's containing folder",
			searchChrome && openFolderLabel === t("workspace.openFolder") && currentName() === leaf, `${openFolderLabel}; now ${currentName()}`);

		click("#workspace-search-toggle");
		const escapeInput = await until(() => {
			const field = document.querySelector<HTMLInputElement>("#workspace-search");
			return field && document.activeElement === field ? field : undefined;
		});
		setInput("#workspace-search", "deep-note");
		await until(() => document.querySelector(entry(`${leafRel}/deep-note.txt`)) || undefined);
		escapeInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await until(() => document.querySelector<HTMLInputElement>("#workspace-search")?.value === "" || undefined);
		const afterClear = !document.querySelector("#workspace-path") && !!document.querySelector("#workspace-search") && document.activeElement === document.querySelector("#workspace-search");
		escapeInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await until(() => currentName() === leaf && document.activeElement?.id === "workspace-path" || undefined);
		click("#workspace-search-toggle");
		await until(() => document.activeElement?.id === "workspace-search" || undefined);
		click("#workspace-search-cancel");
		await until(() => currentName() === leaf && !document.querySelector("#workspace-search") || undefined);
		step("Escape clears subfolder search before closing it, and Cancel closes it directly", afterClear && currentName() === leaf);

		click("#workspace-path");
		await until(() => document.querySelector('.action-menu [data-action="folder-0"]'));
		click('[data-action="folder-0"]');
		await until(() => !document.querySelector("#workspace-path") && !!document.querySelector("#workspace-search") && !document.querySelector(".action-menu") || undefined);
	} catch (error) {
		step("workspace browser self-test", false, String(error));
	}
	if (document.body.dataset.view !== "chat") click("#chat-tab");
	return steps;
}
