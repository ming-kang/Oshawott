import type { Modifiers } from "../contracts/browser.ts";

export interface KeyDefinition { key: string; code: string; keyCode: number; text?: string; location?: number }

const NAMED: Record<string, [code: string, keyCode: number, text?: string, location?: number]> = {
	Enter: ["Enter", 13, "\r"], Tab: ["Tab", 9], Backspace: ["Backspace", 8], Escape: ["Escape", 27], Delete: ["Delete", 46],
	Insert: ["Insert", 45], Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34],
	ArrowLeft: ["ArrowLeft", 37], ArrowUp: ["ArrowUp", 38], ArrowRight: ["ArrowRight", 39], ArrowDown: ["ArrowDown", 40],
	Shift: ["ShiftLeft", 16, undefined, 1], Control: ["ControlLeft", 17, undefined, 1], Alt: ["AltLeft", 18, undefined, 1],
	Meta: ["MetaLeft", 91, undefined, 1], CapsLock: ["CapsLock", 20], ContextMenu: ["ContextMenu", 93], " ": ["Space", 32, " "],
	...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, [`F${index + 1}`, 112 + index]])),
};
const ALIASES: Record<string, string> = {
	Space: " ", Spacebar: " ", Esc: "Escape", Return: "Enter", Del: "Delete", Up: "ArrowUp", Down: "ArrowDown",
	Left: "ArrowLeft", Right: "ArrowRight", Ctrl: "Control", Cmd: "Meta", Command: "Meta", Option: "Alt",
};
const NAMES = new Map([...Object.keys(NAMED), ...Object.keys(ALIASES)].map((name) => [name.toLowerCase(), name]));
const PUNCTUATION: Record<string, [code: string, keyCode: number, shifted: string]> = {
	"-": ["Minus", 189, "_"], "=": ["Equal", 187, "+"], "[": ["BracketLeft", 219, "{"], "]": ["BracketRight", 221, "}"],
	"\\": ["Backslash", 220, "|"], ";": ["Semicolon", 186, ":"], "'": ["Quote", 222, "\""], ",": ["Comma", 188, "<"],
	".": ["Period", 190, ">"], "/": ["Slash", 191, "?"], "`": ["Backquote", 192, "~"],
};
const SHIFTED_DIGITS = ")!@#$%^&*(";

export function keyDefinition(name: string): KeyDefinition {
	const known = name.length > 1 ? NAMES.get(name.toLowerCase()) ?? name : name;
	const key = ALIASES[known] ?? known;
	const named = NAMED[key];
	if (named) {
		const [code, keyCode, text, location] = named;
		return { key, code, keyCode, ...(text === undefined ? {} : { text }), ...(location === undefined ? {} : { location }) };
	}
	if ([...key].length !== 1) throw new Error(`Unknown key "${name}": name it as KeyboardEvent's key (Enter, Escape, ArrowDown, a, …).`);
	if (/^[a-z]$/i.test(key)) return { key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), text: key };
	if (/^\d$/.test(key)) return { key, code: `Digit${key}`, keyCode: 48 + Number(key), text: key };
	const digit = SHIFTED_DIGITS.indexOf(key);
	if (digit >= 0) return { key, code: `Digit${digit}`, keyCode: 48 + digit, text: key };
	for (const [plain, [code, keyCode, shifted]] of Object.entries(PUNCTUATION)) {
		if (key === plain || key === shifted) return { key, code, keyCode, text: key };
	}
	return { key, code: "", keyCode: 0, text: key };
}

const UNSHIFTED_DIGITS = "0123456789";

function shiftedChar(key: string): string {
	if (/^[a-z]$/.test(key)) return key.toUpperCase();
	const digit = UNSHIFTED_DIGITS.indexOf(key);
	if (digit >= 0) return SHIFTED_DIGITS[digit]!;
	for (const [plain, [, , shifted]] of Object.entries(PUNCTUATION)) {
		if (key === plain) return shifted;
	}
	return key;
}

/** The definition of `name` as it goes out with `modifiers` held: Shift shifts letters, digits and punctuation alike. */
export function pressedKey(name: string, modifiers: readonly string[]): KeyDefinition {
	const definition = keyDefinition(name);
	if (!modifiers.includes("Shift")) return definition;
	const shifted = shiftedChar(definition.key);
	return shifted === definition.key ? definition : keyDefinition(shifted);
}

export type HeldKey = Modifiers[number] | "ControlOrMeta";

const HELD = new Set<string>(["Alt", "Control", "Meta", "Shift"] satisfies Modifiers);
const PRIMARY = "controlormeta";

function heldKey(name: string, mac: boolean): Modifiers[number] {
	const key = name.toLowerCase() === PRIMARY ? (mac ? "Meta" : "Control") : keyDefinition(name).key;
	if (!HELD.has(key)) throw new Error(`"${name}" is not a key to hold: it is one of Alt, Control, Meta, Shift and ControlOrMeta.`);
	return key as Modifiers[number];
}

export const heldKeys = (names: readonly string[], mac: boolean): Modifiers => [...new Set(names.map((name) => heldKey(name, mac)))];

/** The key and what is held with it, of a name such as `Control+Enter`, whose last part may be `+` itself. */
export function chordOf(name: string, held: readonly HeldKey[], mac: boolean): { key: string; modifiers: Modifiers } {
	const plus = name.lastIndexOf("+", name.length - 2);
	const before = plus > 0 ? name.slice(0, plus).split("+") : [];
	const modifiers = heldKeys([...held, ...before], mac);
	const { key } = keyDefinition(plus > 0 ? name.slice(plus + 1) : name);
	const lettered = /^[A-Z]$/.test(key) && modifiers.length > 0 && !modifiers.includes("Shift");
	return { key: key === " " ? "Space" : lettered ? key.toLowerCase() : key, modifiers };
}
