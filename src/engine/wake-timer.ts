/** With `onWake`, Durable arms no timer of its own for sleeping tasks, and an alarm wakes only a stopped document. */
export class WakeTimer {
	readonly #now: () => number;
	readonly #wake: () => void;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(now: () => number, wake: () => void) {
		this.#now = now;
		this.#wake = wake;
	}

	arm(at: number | undefined) {
		clearTimeout(this.#timer);
		if (at === undefined) return;
		// A timer can fire before `now()` reaches `at`: Durable would then find nothing due and not offer the wake again.
		this.#timer = setTimeout(() => this.#now() < at ? this.arm(at) : this.#wake(), Math.max(0, at - this.#now()));
	}

	close() {
		clearTimeout(this.#timer);
	}
}
