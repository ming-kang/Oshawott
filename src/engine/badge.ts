const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

interface BadgeOptions {
	readonly write: (text: string) => Promise<unknown>;
	readonly onError: (error: unknown) => void;
}

/** Keeps the toolbar badge at the latest text, one write at a time, retrying until the browser takes it. */
export class Badge {
	readonly #options: BadgeOptions;
	#wanted = "";
	/** Undefined until a write succeeds: the badge may still show an earlier Engine's text. */
	#written: string | undefined;
	#writing = false;
	#retry: ReturnType<typeof setTimeout> | undefined;
	#delay = FIRST_RETRY_MS;
	#closed = false;

	constructor(options: BadgeOptions) {
		this.#options = options;
	}

	show(text: string) {
		if (this.#wanted === text && this.#retry !== undefined) return;
		this.#wanted = text;
		void this.#flush();
	}

	close() {
		this.#closed = true;
		clearTimeout(this.#retry);
	}

	async #flush() {
		if (this.#closed || this.#writing || this.#written === this.#wanted) return;
		clearTimeout(this.#retry);
		this.#retry = undefined;
		this.#writing = true;
		try {
			while (!this.#closed && this.#written !== this.#wanted) {
				const text = this.#wanted;
				await this.#options.write(text);
				this.#written = text;
				this.#delay = FIRST_RETRY_MS;
			}
		} catch (error) {
			this.#written = undefined;
			if (this.#closed) return;
			if (this.#delay === FIRST_RETRY_MS) this.#options.onError(error);
			this.#retry = setTimeout(() => void this.#flush(), this.#delay);
			this.#delay = Math.min(this.#delay * 2, MAX_RETRY_MS);
		} finally {
			this.#writing = false;
		}
	}
}
