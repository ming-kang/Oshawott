interface Connected {
	readonly isConnected: boolean;
}

const REF = /^([a-z0-9]+)\.e(\d+)$/;
const PAGE_LOAD_CHARS = 6;

export function pageUrl(url: string): string {
	const hash = url.indexOf("#");
	return hash < 0 ? url : url.slice(0, hash);
}

function pageLoadId(): string {
	return [...crypto.getRandomValues(new Uint8Array(PAGE_LOAD_CHARS))].map((byte) => (byte % 36).toString(36)).join("");
}

export class RefTable<T extends object & Connected> {
	readonly pageLoad: string;
	#url: string | undefined;
	#next = 1;
	#retired = 0;
	#byRef = new Map<string, WeakRef<T>>();
	#byTarget = new WeakMap<T, string>();

	constructor(pageLoad = pageLoadId()) {
		this.pageLoad = pageLoad;
	}

	observe(url: string) {
		const current = pageUrl(url);
		if (this.#url === current) return;
		this.#url = current;
		if (this.#retired === 0 && this.#byRef.size === 0) return;
		this.#retired = this.#next - 1;
		this.#byRef = new Map();
		this.#byTarget = new WeakMap();
	}

	add(target: T, url: string): string {
		this.observe(url);
		const known = this.#byTarget.get(target);
		if (known) return known;
		const ref = `${this.pageLoad}.e${this.#next++}`;
		this.#byRef.set(ref, new WeakRef(target));
		this.#byTarget.set(target, ref);
		return ref;
	}

	peek(ref: string, url: string): T | undefined {
		this.observe(url);
		return this.#byRef.get(ref)?.deref();
	}

	resolve(ref: string, url: string): T {
		this.observe(url);
		const match = REF.exec(ref);
		if (!match) throw new Error(`"${ref}" is not an element ref: use a ref from a page_snapshot.`);
		if (match[1] !== this.pageLoad) throw new Error(`${ref} is from an earlier page load: take a new snapshot.`);
		if (Number(match[2]) <= this.#retired) throw new Error(`The page navigated since ${ref} was issued: take a new snapshot.`);
		const found = this.#byRef.get(ref)?.deref();
		if (!found?.isConnected) throw new Error(`${ref} is no longer on the page: take a new snapshot.`);
		return found;
	}
}
