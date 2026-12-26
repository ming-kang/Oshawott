import { type Language, savedLanguage } from "../../lib/language.ts";
import { en, type Key } from "./en.ts";
import { zh } from "./zh-CN.ts";

let current: Language | undefined;
export const language = (): Language => current ??= savedLanguage();

export function t(key: Key, ...args: (string | number)[]): string {
	const table = language() === "zh-CN" ? zh : en;
	return table[key].replace(/\{(\d)\}/g, (_, i: string) => String(args[Number(i)] ?? ""));
}
