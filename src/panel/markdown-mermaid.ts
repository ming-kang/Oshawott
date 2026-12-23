import type { Mermaid } from "mermaid";
import { Serial } from "../lib/serial.ts";
import { type FenceEnricher, type FenceHost, registerFence } from "./markdown-fences.ts";
import { t } from "./i18n/index.ts";
import { h } from "./ui.ts";

const MAX_SOURCE = 20_000;
let nextId = 0;

let runtime: Promise<Mermaid> | undefined;
const renders = new Serial();

function loadMermaid(): Promise<Mermaid> {
	runtime ??= import("mermaid").then((mod) => (mod.default ?? mod) as Mermaid)
		.catch((error) => { runtime = undefined; throw error; });
	return runtime;
}

function renderDiagram(id: string, source: string) {
	return renders.run(async () => {
		const mermaid = await loadMermaid();
		mermaid.initialize({
			startOnLoad: false,
			securityLevel: "strict",
			suppressErrorRendering: true,
			htmlLabels: false,
			theme: resolvedTheme(),
		});
		return mermaid.render(id, source);
	});
}

function resolvedTheme(): "dark" | "default" {
	const preference = document.documentElement.dataset.theme;
	const dark = preference === "dark" || (preference !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
	return dark ? "dark" : "default";
}

function safeDiagram(svg: string): Element {
	const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
	const root = parsed.documentElement;
	if (root.nodeName.toLowerCase() !== "svg") throw new Error("Mermaid produced no SVG");
	stripUnsafe(root);
	return root;
}

function stripUnsafe(node: Element) {
	const tag = node.tagName.toLowerCase();
	if (["script", "foreignobject", "iframe", "object", "embed", "image"].includes(tag)) { node.remove(); return; }
	for (const attribute of [...node.attributes]) {
		const name = attribute.name.toLowerCase();
		const value = attribute.value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
		if (name.startsWith("on") || ((name === "href" || name === "xlink:href") && value.startsWith("javascript:"))) node.removeAttribute(attribute.name);
		if (name === "style" && /url\s*\(\s*['"]?https?:/i.test(attribute.value)) node.removeAttribute(attribute.name);
	}
	if (tag === "style" && /@import|url\s*\(\s*['"]?https?:/i.test(node.textContent ?? "")) node.remove();
	for (const child of [...node.children]) stripUnsafe(child);
}

class MermaidFence implements FenceEnricher {
	readonly maxLength = MAX_SOURCE;

	render(host: FenceHost): (() => void) | void {
		if (host.source.length > this.maxLength) { host.revert(); return; }
		host.target.replaceChildren(h("div", { class: "mermaid-pending" }, h("span", { class: "spinner" }), t("markdown.diagramRendering")));
		host.reveal();
		let cancelled = false;
		const id = `oshawott-mermaid-${++nextId}`;
		void renderDiagram(id, host.source).then((result) => {
			const svg: unknown = (result as { svg?: unknown } | undefined)?.svg;
			if (typeof svg !== "string") throw new Error("Mermaid returned no diagram");
			if (cancelled || host.stale()) return;
			host.target.replaceChildren(safeDiagram(svg));
			host.reveal();
		}).catch(() => {
			if (cancelled || host.stale()) return;
			host.revert(true);
		});
		return () => { cancelled = true; };
	}
}

registerFence("mermaid", new MermaidFence());
