interface Connected {
	readonly isConnected: boolean;
}

const REF = /^([a-z]+)([1-9]\d*)$/;

/** Short names for the elements of one document, which `prefix` tells apart from every other document's. */
export class RefTable<T extends object & Connected> {
	readonly #prefix: string;
	readonly #targets: WeakRef<T>[] = [];
	readonly #refs = new WeakMap<T, string>();
	readonly #shown = new Map<string, string>();

	constructor(prefix: string) {
		this.#prefix = prefix;
	}

	/** The target's ref, for a reader who is told it is `what`. */
	show(target: T, what: string): string {
		let ref = this.#refs.get(target);
		if (ref === undefined) {
			ref = `${this.#prefix}${this.#targets.push(new WeakRef(target))}`;
			this.#refs.set(target, ref);
		}
		this.#shown.set(ref, what);
		return ref;
	}

	peek(ref: string): T | undefined {
		const [, prefix, number] = REF.exec(ref) ?? [];
		return prefix === this.#prefix ? this.#targets[Number(number) - 1]?.deref() : undefined;
	}

	resolve(ref: string): T {
		const prefix = REF.exec(ref)?.[1];
		if (prefix === undefined) throw new Error(`"${ref}" is not an element ref: use one from a page_snapshot.`);
		if (prefix !== this.#prefix) throw new Error(`${ref} is from another page, or from before this one loaded: take a new snapshot.`);
		const target = this.peek(ref);
		if (!target?.isConnected) throw new Error(`${ref}${this.#shown.has(ref) ? ` (${this.#shown.get(ref)})` : ""} is no longer on the page: take a new snapshot.`);
		return target;
	}

	/** Refuses, once, a target that is not what the reader was told: pages reuse an element for something else. */
	confirm(ref: string, now: (target: T) => string): T {
		const target = this.resolve(ref);
		const before = this.#shown.get(ref);
		const what = now(target);
		if (what === before) return target;
		this.#shown.set(ref, what);
		throw new Error(`Nothing was done: ${ref} was ${before} and is now ${what}. If that is what you mean, repeat the call; otherwise take a new snapshot.`);
	}
}
