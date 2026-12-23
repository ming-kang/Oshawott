import type { Observation, Observer, WatchEnd } from "@earendil-works/pi-durable";
import type { Context } from "../lib/chord.ts";

/** Gives `accept` the current value, unless a newer one arrived while observing began, and every later one. */
export async function follow<T>(
	observe: (observer: Observer<T>) => Promise<Observation<T> | undefined>, accept: (value: T, context: Context) => void, ended: (end: WatchEnd) => void, context: Context,
): Promise<Observation<T> | undefined> {
	let advanced = false;
	const observation = await observe({
		advance: (call, ctx) => {
			if (call.kind !== "value") return;
			advanced = true;
			accept(call.value, ctx);
		},
		end: ended,
	});
	if (observation && !advanced) accept(observation.value, context);
	return observation;
}
