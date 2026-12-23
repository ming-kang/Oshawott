import type { PageChanges } from "../contracts/page.ts";
import { LIMITS } from "../contracts/page-limits.ts";
import { clip, squash } from "../lib/text.ts";
import { controlsOf, indented, type Line, lineKey, lineText, outline } from "./outline.ts";
import type { Wheel } from "./scroll.ts";
import { pageElement, peek } from "./tree.ts";

const KEEP_ERRORS = 20;
const MAX_PENDING = 64;
const TTL_MS = 120_000;

const pageLines = () => outline(document.body ?? document.documentElement, LIMITS.receiptScan).lines;

/** How often the page shows each line. */
function census(): Map<string, number> {
	const counts = new Map<string, number>();
	for (const line of pageLines()) {
		const key = lineKey(line);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

/** The most telling of `lines` that fit, as they stand on the page: what dialogs and alerts say comes before the rest. */
function shownOf(lines: readonly Line[]): string[] {
	const picked = new Set<Line>();
	let room: number = LIMITS.appearedChars;
	for (const line of [...lines.filter((line) => line.urgent), ...lines.filter((line) => !line.urgent)]) {
		room -= Math.min(lineKey(line).length, LIMITS.appearedLine);
		if (room < 0 || picked.size >= LIMITS.appeared) break;
		picked.add(line);
	}
	const shown = lines.filter((line) => picked.has(line));
	const margin = Math.min(...shown.map((line) => line.depth));
	return shown.map((line) => indented(line.depth - margin, clip(lineText(line), LIMITS.appearedLine)));
}

/** Lines the page shows now and did not `before`, but for one that only shows the target, which the receipt gives by itself. */
function appearedSince(before: ReadonlyMap<string, number>, target: Element | undefined): Pick<PageChanges, "appeared" | "appearedMore"> {
	const left = new Map(before);
	const appeared = pageLines().filter((line) => {
		const key = lineKey(line);
		const known = left.get(key) ?? 0;
		if (known > 0) left.set(key, known - 1);
		return known === 0 && !(target !== undefined && line.parts.length === 1 && controlsOf(line)[0] === target);
	});
	const shown = shownOf(appeared);
	return {
		...(shown.length ? { appeared: shown } : {}),
		...(appeared.length > shown.length ? { appearedMore: appeared.length - shown.length } : {}),
	};
}

interface Receipt {
	readonly before: ReadonlyMap<string, number>;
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
			const receipt: Receipt = { before: census(), errorSeq: this.#errorSeq };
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
		const target = ref === undefined ? undefined : peek(ref);
		return {
			url: clip(location.href, LIMITS.url),
			title: clip(document.title, LIMITS.title),
			...appearedSince(receipt.before, target),
			...(ref === undefined ? {} : target?.isConnected ? { target: pageElement(target) } : { targetGone: true }),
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
