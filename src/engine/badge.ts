const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

interface BadgeOptions {
	readonly write: (text: string) => Promise<unknown>;
	readonly onError: (error: unknown) => void;
}

export class Badge {
	readonly #options: BadgeOptions;
	#wanted = "";
	#confirmed: string | undefined;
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
		if (this.#closed || this.#writing || this.#confirmed === this.#wanted) return;
		clearTimeout(this.#retry);
		this.#retry = undefined;
		this.#writing = true;
		try {
			while (!this.#closed && this.#confirmed !== this.#wanted) {
				const text = this.#wanted;
				await this.#options.write(text);
				this.#confirmed = text;
				this.#delay = FIRST_RETRY_MS;
			}
		} catch (error) {
			this.#confirmed = undefined;
			if (this.#closed) return;
			if (this.#delay === FIRST_RETRY_MS) this.#options.onError(error);
			this.#retry = setTimeout(() => void this.#flush(), this.#delay);
			this.#delay = Math.min(this.#delay * 2, MAX_RETRY_MS);
		} finally {
			this.#writing = false;
		}
	}
}
