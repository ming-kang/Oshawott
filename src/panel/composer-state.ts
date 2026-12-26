import { computed, shallowRef } from "vue";
import type { AttachmentInput } from "../contracts/chat.ts";
import { AttachmentPicker, type KeepElsewhere, pendingInput } from "./attachments.ts";
import type { ComposerDraft } from "./drafts.ts";
import type { DraftSource } from "./draft-session.ts";

export class ComposerState implements DraftSource {
	readonly #text = shallowRef("");
	readonly #revision = shallowRef(0);
	readonly prompt = shallowRef<HTMLTextAreaElement>();
	readonly modelButton = shallowRef<HTMLButtonElement>();
	readonly thinkingButton = shallowRef<HTMLButtonElement>();
	readonly stopButton = shallowRef<HTMLButtonElement>();
	readonly sendButton = shallowRef<HTMLButtonElement>();
	readonly dock = shallowRef<HTMLElement>();
	readonly attachments: AttachmentPicker;
	readonly hasContent = computed(() => Boolean(this.text.trim() || this.attachments.items.length));

	constructor(onChange: () => void, keepElsewhere: KeepElsewhere) {
		this.attachments = new AttachmentPicker(() => {
			this.#revision.value++;
			onChange();
		}, keepElsewhere);
		this.onChange = onChange;
	}

	private readonly onChange: () => void;

	get text() { return this.#text.value; }
	set text(value: string) { this.#text.value = value; }
	get revision() { return this.#revision.value; }

	editText(value: string) {
		this.#text.value = value;
		this.#revision.value++;
		this.onChange();
	}

	pending(): AttachmentInput[] {
		return this.attachments.items.map(pendingInput);
	}

	draft(): ComposerDraft {
		return { text: this.text, attachments: this.pending(), updatedAt: Date.now() };
	}

	restore(draft: ComposerDraft | undefined) {
		this.text = draft?.text ?? "";
		this.attachments.restore(draft?.attachments ?? []);
	}

	reset() {
		this.#revision.value++;
		this.text = "";
		this.attachments.clear();
	}

	clearText() {
		this.text = "";
		this.#revision.value++;
	}

	focus(options?: FocusOptions) { this.prompt.value?.focus(options); }

	insertText(text: string) {
		const prompt = this.prompt.value;
		const focused = prompt && document.activeElement === prompt;
		const start = focused ? prompt.selectionStart : this.text.length;
		const end = focused ? prompt.selectionEnd : start;
		this.replaceText(start, end, `${/\S$/.test(this.text.slice(0, start)) ? " " : ""}${text}`);
	}

	/** For what arrives while the user may be typing: keeps the focus, and the caret unless it is at the end. */
	appendText(text: string) {
		const prompt = this.prompt.value;
		const caret = prompt && prompt.selectionStart < this.text.length ? [prompt.selectionStart, prompt.selectionEnd] as const : undefined;
		this.editText(`${this.text}${/\S$/.test(this.text) ? " " : ""}${text} `);
		if (!prompt) return;
		prompt.value = this.text;
		prompt.setSelectionRange(...caret ?? [this.text.length, this.text.length]);
	}

	/** Leaves the caret below the quote, for what the user wants of it. */
	quote(text: string, source: string) {
		const lines = [...text.trim().split(/\r?\n/), ...(source ? [`— ${source}`] : [])].map((line) => `> ${line}`).join("\n");
		this.editText(`${this.text.trim() ? `${this.text.trimEnd()}\n\n` : ""}${lines}\n\n`);
		const prompt = this.prompt.value;
		if (!prompt) return;
		prompt.value = this.text;
		prompt.focus({ preventScroll: true });
		prompt.setSelectionRange(this.text.length, this.text.length);
	}

	/** Leaves the caret after `text` and a space. */
	replaceText(start: number, end: number, text: string) {
		const prompt = this.prompt.value;
		const before = this.text.slice(0, start) + text;
		const after = this.text.slice(end);
		this.editText(`${before} ${after.replace(/^ /, "")}`);
		if (!prompt) return;
		prompt.value = this.text;
		prompt.focus({ preventScroll: true });
		prompt.setSelectionRange(before.length + 1, before.length + 1);
	}

	resize() {
		const prompt = this.prompt.value;
		if (!prompt) return;
		prompt.style.height = "auto";
		prompt.style.height = `${Math.min(prompt.scrollHeight, Math.round(innerHeight * 0.4))}px`;
	}
}
