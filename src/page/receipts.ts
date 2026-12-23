import type { PageChanges, PageElement } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { clip, squash } from "../lib/text.ts";
import type { Wheel } from "./scroll.ts";
import { deepMatching, INTERACTIVE, lineOf, matching, nameOf, peek, visible } from "./tree.ts";

const DIALOGS = "dialog[open], [role=dialog], [role=alertdialog]";
const RECORD_SCAN = 5_000;
const KEEP_ERRORS = 20;
const MAX_PENDING = 16;
const TTL_MS = 30_000;

const openDialogs = () => matching(DIALOGS).filter(visible);

function dialogName(dialog: Element): string {
	const labelled = dialog.getAttribute("aria-label")
		?? dialog.querySelector("h1, h2, h3, h4, h5, h6, [role=heading]")?.textContent;
	return clip(squash(labelled ?? ""), LIMITS.name) || nameOf(dialog);
}

function seenElements(): Set<Element> {
	const seen = new Set<Element>();
	let scanned = 0;
	for (const candidate of deepMatching(document.documentElement, INTERACTIVE)) {
		if (++scanned > RECORD_SCAN || visible(candidate)) seen.add(candidate);
	}
	return seen;
}

function appearedSince(seen: ReadonlySet<Element>): Pick<PageChanges, "appeared" | "appearedMore"> {
	const appeared: PageElement[] = [];
	for (const candidate of deepMatching(document.documentElement, INTERACTIVE)) {
		if (seen.has(candidate) || !visible(candidate)) continue;
		if (appeared.length >= LIMITS.appeared) return { appeared, appearedMore: true };
		appeared.push(lineOf(candidate));
	}
	return appeared.length ? { appeared } : {};
}

function targetNow(ref: string | undefined): Pick<PageChanges, "target" | "targetGone"> {
	if (ref === undefined) return {};
	const target = peek(ref);
	return target?.isConnected ? { target: lineOf(target) } : { targetGone: true };
}

interface Receipt {
	readonly dialogs: ReadonlySet<Element>;
	readonly seen: ReadonlySet<Element>;
	readonly errorSeq: number;
	wheel?: Wheel;
}

export class Receipts {
	readonly #errors: { seq: number; message: string }[] = [];
	#errorSeq = 0;
	readonly #pending = new Map<string, { receipt: Receipt; expiry: ReturnType<typeof setTimeout> }>();

	/** Errors reach this world as events named `eventName`, sent by a script in the page's own. */
	watchErrors(eventName: string) {
		document.addEventListener(eventName, (event) => {
			this.#errors.push({ seq: ++this.#errorSeq, message: clip(squash(String((event as CustomEvent).detail)), LIMITS.errorMessage) });
			if (this.#errors.length > KEEP_ERRORS) this.#errors.shift();
		});
	}

	track<A, R>(act: (args: A, receipt: { wheel?: Wheel }) => R): (args: A & { receiptId: string }) => Promise<R> {
		return async (args) => {
			const receipt: Receipt = { dialogs: new Set(openDialogs()), seen: seenElements(), errorSeq: this.#errorSeq };
			const result = act(args, receipt);
			this.#take(args.receiptId);
			if (this.#pending.size >= MAX_PENDING) this.#take(this.#pending.keys().next().value!);
			this.#pending.set(args.receiptId, { receipt, expiry: setTimeout(() => this.#take(args.receiptId), TTL_MS) });
			return result;
		};
	}

	async changes({ receiptId, ref }: { receiptId: string; ref?: string }): Promise<PageChanges | null> {
		const receipt = this.#take(receiptId);
		if (!receipt) return null;
		const scrolled = await receipt.wheel?.report();
		const errors = [...new Set(this.#errors.filter(({ seq }) => seq > receipt.errorSeq).map(({ message }) => message))].slice(0, LIMITS.errors);
		return {
			url: clip(location.href, LIMITS.url),
			title: clip(document.title, LIMITS.title),
			opened: [...new Set(openDialogs().filter((dialog) => !receipt.dialogs.has(dialog)).map(dialogName))],
			...appearedSince(receipt.seen),
			...targetNow(ref),
			...(errors.length ? { errors } : {}),
			...(scrolled ? { scrolled } : {}),
		};
	}

	#take(id: string): Receipt | undefined {
		const pending = this.#pending.get(id);
		clearTimeout(pending?.expiry);
		this.#pending.delete(id);
		return pending?.receipt;
	}
}
