import { Serial } from "../lib/serial.ts";
import { ext } from "../platform/webext.ts";

const KEY = "oshawott-ref-prefix";
const LETTERS = 26;
const COUNT = LETTERS + LETTERS ** 2;

const letter = (index: number) => String.fromCharCode(97 + index);
const prefixAt = (index: number) =>
	index < LETTERS ? letter(index) : letter(Math.floor((index - LETTERS) / LETTERS)) + letter((index - LETTERS) % LETTERS);

export function refPrefixes(): () => Promise<string> {
	const line = new Serial();
	return () => line.run(async () => {
		const stored = (await ext.storage.local.get(KEY))[KEY];
		const index = typeof stored === "number" ? stored % COUNT : 0;
		await ext.storage.local.set({ [KEY]: index + 1 });
		return prefixAt(index);
	});
}
