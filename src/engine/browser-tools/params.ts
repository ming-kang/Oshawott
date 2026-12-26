import { arr, int, num, opt, type Schema, str, union } from "@earendil-works/pi-schema";
import { about } from "../../lib/chord.ts";
import type { Spot } from "../../contracts/page.ts";

export const tabId = opt(int({ description: "Default: the chat's target tab." }));

type Place = string | number[];

/** Described as a whole: a script's declarations leave out what the members of a union say. */
export const place = (description: string): Schema<Place> => about(union([str(), arr(num(), { minItems: 2, maxItems: 2 })]), description);
export const POINT = "a point [x, y] in viewport CSS pixels";

export const elementOf = (ref: string | undefined): Spot | undefined => (ref === undefined ? undefined : { ref });

export function spotOf(at: Place): Spot {
	if (typeof at === "string") return { ref: at };
	const [x = 0, y = 0] = at;
	return { x, y };
}
