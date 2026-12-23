import { sleep } from "../../lib/time.ts";
import { click, until } from "./dom.ts";
import { closeFile } from "./workspace.ts";

type AttachmentTestStep = { name: string; ok: boolean; detail?: string };

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const chips = () => [...document.querySelectorAll<HTMLElement>("#attachment-tray .attachment-chip:not(.attachment-error)")];

export async function testAttachmentComposer(): Promise<AttachmentTestStep[]> {
	const steps: AttachmentTestStep[] = [];
	const step = (name: string, ok: boolean, detail = "") => steps.push({ name, ok, ...(detail ? { detail } : {}) });
	const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
	try {
		const text = new File(["attachment body\n第二行"], "notes.txt", { type: "text/plain" });
		const transfer = new DataTransfer();
		transfer.items.add(text);
		transfer.items.add(new File([new Uint8Array([0xff])], "broken.txt", { type: "text/plain" }));
		const input = document.querySelector<HTMLInputElement>("#attachment-input")!;
		input.files = transfer.files;
		input.dispatchEvent(new Event("change", { bubbles: true }));
		await until(() => prompt.value.includes("@broken.txt"));
		step("a file the composer cannot attach goes to the workspace and is mentioned", chips().length === 1 && !document.querySelector("#attachment-tray .attachment-error"));

		const imageTransfer = new DataTransfer();
		imageTransfer.items.add(new File([bytes(PNG)], "pixel.png", { type: "image/png" }));
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: imageTransfer });
		prompt.dispatchEvent(paste);
		await until(() => chips().length === 2 || undefined);

		const dropTransfer = new DataTransfer();
		dropTransfer.items.add(new File(["a,b\n1,2"], "table.csv", { type: "text/csv" }));
		const drop = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(drop, "dataTransfer", { value: dropTransfer });
		document.querySelector("#composer")!.dispatchEvent(drop);
		await until(() => chips().length === 3 || undefined);
		const names = chips().map((chip) => chip.querySelector(".attachment-name")?.textContent);
		step("file picker, clipboard and drop share the attachment pipeline", names.join(",") === "notes.txt,pixel.png,table.csv" && Boolean(document.querySelector("#attachment-tray img")), names.join(", "));

		prompt.value = "Attachment draft";
		prompt.dispatchEvent(new Event("input", { bubbles: true }));
		await sleep(300);
		click("#new-chat");
		await until(() => !prompt.value && chips().length === 0 || undefined);
		step("a new chat has no rename action", !document.querySelector("#title button"));
		click("#chats-toggle");
		await until(() => document.querySelector(".chat-item .chat-select"));
		click(".chat-item .chat-select");
		await until(() => prompt.value === "Attachment draft" && chips().length === 3 || undefined);
		step("text and pending bytes restore only their own chat", prompt.value === "Attachment draft" && chips().length === 3);

		await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
		click("#send");
		const cards = await until(() => {
			const users = [...document.querySelectorAll<HTMLElement>(".msg.user")];
			const found = users.at(-1)?.querySelectorAll(".user-attachment");
			return found?.length === 3 && document.body.dataset.busy === "false" ? [...found] : undefined;
		}, 30_000);
		const lastUser = () => [...document.querySelectorAll<HTMLElement>(".msg.user")].at(-1);
		await until(() => lastUser()?.querySelector(".user-attachment-preview"));
		step("history renders files to open and an image without exposing metadata", cards.every((card) => card.getAttribute("data-path")?.startsWith("/attachments/")) && !lastUser()?.textContent?.includes("oshawott-attachments"));
		step("a successful send clears only submitted composer content", !prompt.value && chips().length === 0);

		(cards.find((card) => card.getAttribute("data-path")?.endsWith("notes.txt")) as HTMLElement).click();
		const preview = await until(() => document.querySelector('#file .file-preview[data-status="text"]'));
		step("history opens the same text attachment", preview.textContent === "attachment body\n第二行", preview.textContent ?? "");
		await closeFile();
	} catch (error) {
		step("attachment browser self-test", false, String(error));
	}
	return steps;
}
