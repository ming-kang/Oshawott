import { ChordError } from "../lib/chord.ts";

export const gone = (id: number) => new ChordError({ code: "gone", message: `No chat ${id}` });

export function invalid(message: string): never {
	throw new ChordError({ code: "invalid", reason: "args", message });
}
