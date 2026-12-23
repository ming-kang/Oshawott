import { nextTick, shallowRef, watch, type ComputedRef } from "vue";
import { ChordError } from "../lib/chord.ts";
import { problems } from "../lib/problems.ts";
import { t } from "./i18n/index.ts";

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, string | number | boolean | null | undefined | ((event: never) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: (Child | Child[])[]) {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(props ?? {})) {
		if (value === undefined || value === null || value === false) continue;
		if (typeof value === "function") element.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
		else if (name === "class") element.className = String(value);
		else element.setAttribute(name, value === true ? "" : String(value));
	}
	append(element, children);
	return element;
}

export function append(parent: Node, children: (Child | Child[])[]) {
	for (const child of children.flat()) {
		if (child === null || child === undefined || child === false) continue;
		parent.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
	}
}

const SVG = "http://www.w3.org/2000/svg";

type IconShape = string
	| { readonly circle: readonly [cx: number, cy: number, r: number] }
	| { readonly rect: readonly [x: number, y: number, width: number, height: number, rx: number] };

const ICONS = {
	plus: ["M12 5v14", "M5 12h14"],
	paperclip: ["m8 12 6.5-6.5a3 3 0 0 1 4.2 4.2l-8.4 8.4a5 5 0 0 1-7.1-7.1l8.5-8.5", "m6 14.5 8.5-8.5"],
	compose: ["M12 20h8", "M15.5 4.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"],
	sliders: ["M4 7h9", "M19 7h1", "M4 17h3", "M13 17h7", { circle: [16, 7, 2.5] }, { circle: [10, 17, 2.5] }],
	send: ["M12 19V5.5", "M6 11l6-6 6 6"],
	stop: [{ rect: [7, 7, 10, 10, 2] }],
	chevron: ["m7 10 5 5 5-5"],
	back: ["m14.5 6-6 6 6 6"],
	forward: ["m9.5 6 6 6-6 6"],
	check: ["m5 12.5 4.5 4.5L19 7.5"],
	x: ["M6.5 6.5l11 11", "M17.5 6.5l-11 11"],
	copy: [{ rect: [9, 9, 11, 11, 2] }, "M15 5V4.5A1.5 1.5 0 0 0 13.5 3h-9A1.5 1.5 0 0 0 3 4.5v9A1.5 1.5 0 0 0 4.5 15H5"],
	eye: ["M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z", { circle: [12, 12, 3] }],
	camera: [{ rect: [3, 7, 18, 13, 2] }, "M9.5 7 10.8 5h2.4L14.5 7", { circle: [12, 13.5, 3.5] }],
	pointer: ["M5.5 3.5 19 10l-6 1.8-2.2 6.2Z", "m13 12 5.5 5.5"],
	keyboard: [{ rect: [2.5, 6, 19, 12, 2.5] }, "M6.5 10h1", "M10.5 10h1", "M14.5 10h1", "M7 14h10"],
	scroll: ["M12 3.5v17", "m8 7.5 4-4 4 4", "m8 16.5 4 4 4-4"],
	move: ["M12 3v18", "M3 12h18", "m9 6 3-3 3 3", "m9 18 3 3 3-3", "m6 9-3 3 3 3", "m18 9 3 3-3 3"],
	tabs: ["M3 8.5 12 4l9 4.5-9 4.5Z", "m3 13 9 4.5 9-4.5", "m3 17 9 4.5 9-4.5"],
	upload: ["M12 15V3", "m7 8 5-5 5 5", "M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
	folderPlus: ["M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z", "M12 10.5v6", "M9 13.5h6"],
	sort: ["M4 7h16", "M4 12h10", "M4 17h5"],
	transfer: ["M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z", "M8 13.5h7", "m12.5 10.5 3 3-3 3"],
	mention: [{ circle: [12, 12, 4] }, "M16 8v5a3 3 0 0 0 5 2.2V12a9 9 0 1 0-3.6 7.2"],
	terminal: [{ rect: [3, 4, 18, 16, 2.5] }, "m7 9 3 3-3 3", "M13 15h4"],
	external: ["M14 4h6v6", "M20 4l-8.5 8.5", "M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"],
	code: ["m8 8-4 4 4 4", "m16 8 4 4-4 4", "m13.5 5-3 14"],
	wrap: ["M4 7h16", "M4 12h12a4 4 0 0 1 0 8h-5", "m13 17-3 3 3 3"],
	alert: [{ circle: [12, 12, 9] }, "M12 7.5v5.5", "M12 16.5v.01"],
	globe: [{ circle: [12, 12, 9] }, "M3 12h18", "M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"],
	key: [{ circle: [8, 15.5, 4] }, "m11 12.5 8.5-8.5", "m16.5 7 2.5 2.5"],
	trash: ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7", "M9 7V4.5h6V7"],
	bulb: ["M9 18h6", "M10 21h4", "M12 3a6 6 0 0 0-3.8 10.6c.6.5.8 1.2.8 1.9V16h6v-.5c0-.7.2-1.4.8-1.9A6 6 0 0 0 12 3Z"],
	down: ["M12 5v14", "m6 13 6 6 6-6"],
	tool: ["M14.7 6.3a4 4 0 0 0-5.4 5.4L3.5 17.5l3 3 5.8-5.8a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4Z"],
	list: ["M9 6.5h11", "M9 12h11", "M9 17.5h11", "M4.5 6.5h.01", "M4.5 12h.01", "M4.5 17.5h.01"],
	chats: ["M5.5 4h13A2.5 2.5 0 0 1 21 6.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V17h-1A2.5 2.5 0 0 1 3 14.5v-8A2.5 2.5 0 0 1 5.5 4Z", "M8 8.8h8", "M8 12.4h5"],
	table: [{ rect: [3.5, 4.5, 17, 15, 2.5] }, "M3.5 9.8h17", "M9.8 9.8v9.7"],
	form: [{ rect: [4, 4, 16, 16, 2.5] }, "M8 9h8", "M8 13h8", "M8 17h4"],
	file: ["M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z", "M14 3v6h6", "M8 13h8", "M8 17h5"],
	folder: ["M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"],
	download: ["M12 3v12", "m7 10 5 5 5-5", "M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
	refresh: ["M20 12a8 8 0 1 1-2.34-5.66L20 8.7", "M20 4v4.7h-4.7"],
	clock: [{ circle: [12, 12, 9] }, "M12 7v5l3.5 2"],
	more: [{ circle: [5.5, 12, 1] }, { circle: [12, 12, 1] }, { circle: [18.5, 12, 1] }],
	search: [{ circle: [11, 11, 6.5] }, "m16 16 4.5 4.5"],
	insert: ["M6 4h1a2 2 0 0 1 2 2 2 2 0 0 1 2-2h1", "M9 6v12", "M12 20h-1a2 2 0 0 1-2-2 2 2 0 0 1-2 2H6", "M5 8H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1", "M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7"],
} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICONS;

export function iconShapes(name: IconName) {
	const shapes: readonly IconShape[] = ICONS[name];
	return shapes.map((shape) => {
		if (typeof shape === "string") return { tag: "path", attrs: { d: shape } } as const;
		if ("circle" in shape) {
			const [cx, cy, r] = shape.circle;
			return { tag: "circle", attrs: { cx, cy, r } } as const;
		}
		const [x, y, width, height, rx] = shape.rect;
		return { tag: "rect", attrs: { x, y, width, height, rx } } as const;
	});
}

export function icon(name: IconName, size = 16): SVGSVGElement {
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("aria-hidden", "true");
	svg.classList.add("icon");
	for (const { tag, attrs } of iconShapes(name)) {
		const node = document.createElementNS(SVG, tag);
		for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
		svg.appendChild(node);
	}
	return svg;
}

let toasts: HTMLElement | undefined;

type ToastAction = { readonly label: string; run(): void };

export function toast(text: string, tone: "info" | "error" = "info", action?: ToastAction) {
	if (!toasts?.isConnected) {
		toasts = h("div", { class: "toasts" });
		document.body.appendChild(toasts);
	}
	const undo = action && h("button", { class: "toast-action", type: "button", onclick: () => action.run() }, action.label);
	const node = h("div", { class: "toast", "data-tone": tone, role: tone === "error" ? "alert" : "status" }, text, undo);
	for (const shown of [...toasts.children]) if (shown.textContent === node.textContent) shown.remove();
	toasts.appendChild(node);
	const leave = () => {
		clearTimeout(timer);
		node.classList.add("leaving");
		setTimeout(() => node.remove(), 300);
	};
	const timer = setTimeout(leave, action ? 8000 : Math.min(10_000, (tone === "error" ? 4000 : 2000) + text.length * 60));
	node.addEventListener("click", leave);
}

export function errorMessage(error: unknown): string {
	const details = error instanceof ChordError ? error.details : undefined;
	if (details && typeof details === "object" && "problem" in details && "args" in details) {
		const { problem, args } = details;
		if (typeof problem === "string" && Object.hasOwn(problems, problem) && Array.isArray(args)
			&& args.every((arg) => typeof arg === "string" || typeof arg === "number")) {
			return t(problem as keyof typeof problems, ...args);
		}
	}
	return String((error as Error)?.message ?? error);
}

export function toastError(error: unknown) {
	toast(errorMessage(error), "error");
}

export function useCombobox<T>(options: ComputedRef<readonly T[]>, pick: (option: T) => void, selected?: (option: T) => boolean) {
	const list = shallowRef<HTMLElement>();
	const active = shallowRef(0);
	const activate = (index: number) => {
		active.value = Math.max(0, Math.min(index, options.value.length - 1));
		void nextTick(() => list.value?.querySelector('[role="option"].active')?.scrollIntoView({ block: "nearest" }));
	};
	watch(options, (items) => activate(selected ? items.findIndex(selected) : 0), { immediate: true });
	const navigate = (event: KeyboardEvent) => {
		if (event.isComposing || event.keyCode === 229) return;
		switch (event.key) {
			case "ArrowDown": activate(active.value + 1); break;
			case "ArrowUp": activate(active.value - 1); break;
			case "Home": activate(0); break;
			case "End": activate(options.value.length - 1); break;
			case "Enter": {
				const option = options.value[active.value];
				if (option !== undefined) pick(option);
				break;
			}
			default: return;
		}
		event.preventDefault();
	};
	return { list, active, navigate, activate };
}

export function useAction() {
	const pending = shallowRef(false);
	const run = async (work: () => Promise<unknown>) => {
		if (pending.value) return;
		pending.value = true;
		try { await work(); } catch (error) { toastError(error); } finally { pending.value = false; }
	};
	return { pending, run };
}

export function download(content: Blob, name: string) {
	const url = URL.createObjectURL(content.slice(0, content.size, "application/octet-stream"));
	const link = h("a", { href: url, download: name, hidden: true });
	document.body.append(link);
	link.click();
	link.remove();
	// Firefox may begin its download after the click returns.
	setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

export function copyButton(text: () => string, label: string): HTMLButtonElement {
	const button = h("button", { class: "icon-btn small", type: "button", title: label, "aria-label": label }, icon("copy", 14));
	let restore: ReturnType<typeof setTimeout> | undefined;
	button.addEventListener("click", async () => {
		if (!(await copyText(text()))) return toast(t("copyFailed"), "error");
		clearTimeout(restore);
		button.replaceChildren(icon("check", 14));
		button.title = t("copied");
		button.setAttribute("aria-label", t("copied"));
		restore = setTimeout(() => {
			button.replaceChildren(icon("copy", 14));
			button.title = label;
			button.setAttribute("aria-label", label);
		}, 1200);
	});
	return button;
}
