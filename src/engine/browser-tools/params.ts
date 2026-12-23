import { arr, int, num, opt, type Schema, str, union } from "@earendil-works/pi-schema";
import type { Spot } from "../../contracts/page.ts";

export const tabId = opt(int({ description: "Default: the chat's target tab." }));

type Place = string | number[];

/** Where a pointer goes. */
export const place = (description: string): Schema<Place> => union([
	str({ description }),
	arr(num(), { minItems: 2, maxItems: 2, description: "Or a point [x, y] in viewport CSS pixels." }),
]);

export const elementOf = (ref: string | undefined): Spot | undefined => (ref === undefined ? undefined : { ref });

export function spotOf(at: Place): Spot {
	if (typeof at === "string") return { ref: at };
	const [x = 0, y = 0] = at;
	return { x, y };
}
