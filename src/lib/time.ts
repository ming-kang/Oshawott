/** Resolves early when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		if (signal?.aborted) done();
		else signal?.addEventListener("abort", done, { once: true });
	});
}

/** `work`, or what `late` returns or throws when `work` takes longer than `ms`. */
export async function within<T, L>(ms: number, work: Promise<T>, late: () => L): Promise<T | L> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const expired = Symbol();
		const first = await Promise.race([work, new Promise<typeof expired>((resolve) => { timer = setTimeout(() => resolve(expired), ms); })]);
		return first === expired ? late() : first as T;
	} finally {
		clearTimeout(timer);
	}
}
