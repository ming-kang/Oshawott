import { atArgs, dragArgs } from "../../contracts/tool-args.ts";
import { clip } from "../../lib/text.ts";
import { t } from "../i18n/index.ts";
import { codeBlock } from "../tool-highlight.ts";
import { h } from "../ui.ts";
import { clampedText, count, detailsOf, joined, kvBody, type KvRow, kvRows, record, type ToolArgs, type ToolBodyView, type ToolResult, type ToolView } from "./view.ts";

const refOrSelectorMeta = (args: ToolArgs): string => String(args.ref ?? args.selector ?? "");
const quotedTextMeta = (args: ToolArgs): string => `“${clip(String(args.text ?? ""), 40)}”`;

const placeMeta = (place: unknown) => (Array.isArray(place) ? place.join(", ") : typeof place === "string" ? place : undefined);
const at = (args: ToolArgs) => placeMeta(args.at);

const elementLabel = (result: ToolResult | undefined): string | undefined => {
	const element = record(record(result?.details)?.element);
	if (!element || typeof element.role !== "string" || typeof element.name !== "string") return undefined;
	return element.name ? `${clip(element.name, 40)} (${element.role})` : element.role;
};

function keycaps(args: ToolArgs): Node | undefined {
	const parts = [...(Array.isArray(args.modifiers) ? args.modifiers : []), args.key ?? ""].map(String).filter(Boolean);
	if (!parts.length) return undefined;
	const nodes: Node[] = [];
	for (const [index, part] of parts.entries()) {
		if (index > 0) nodes.push(h("span", { class: "tv-kbd-sep" }, "+"));
		nodes.push(h("kbd", { class: "tv-kbd" }, part));
	}
	return h("span", { class: "tv-kbd-group" }, ...nodes);
}

const snapshotBody = (_args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const snapshot = detailsOf(result, "page_snapshot");
	if (!snapshot) return undefined;
	const shown = snapshot.elements ?? [];
	const content = h("div", { class: "tool-view" },
		snapshot.title ? h("div", { class: "tv-title" }, snapshot.title) : null,
		shown.length ? h("div", { class: "tv-rows" },
			...shown.map((element) => h("div", { class: "tv-row" },
				h("span", { class: "tv-ref" }, element.ref),
				h("span", { class: "tv-role" }, element.role),
				h("span", { class: "tv-name" }, element.name || "—"),
			)),
			snapshot.elementCount > shown.length ? h("div", { class: "tv-note" }, t("tool.more", snapshot.elementCount - shown.length)) : null,
		) : null,
		snapshot.text ? h("div", { class: "tv-text" }, snapshot.text) : null,
	);
	return { label: snapshot.url || undefined, content, copyText: result?.text };
};

const inspectBody = (_args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const inspected = detailsOf(result, "page_inspect");
	if (!inspected?.elements.length) return undefined;
	const elements = inspected.elements.map(({ tag, ref, visible, box, attributes, styles, html }) => {
		const boxText = box && `x=${box.x} y=${box.y} ${box.width}×${box.height}${box.inViewport ? ", in viewport" : ""}`;
		const attr = Object.entries(attributes ?? {}).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
		const style = Object.entries(styles ?? {}).map(([key, value]) => `${key}: ${value}`).join("; ");
		return h("div", { class: "tv-inspect-item" },
			h("div", { class: "tv-head" },
				h("span", { class: "tv-tag" }, `<${tag}>`),
				h("span", { class: "tv-ref" }, ref),
				visible ? null : h("span", { class: "tv-chip" }, t("tool.hidden")),
				boxText ? h("span", { class: "tv-meta mono" }, boxText) : null,
			),
			kvRows([["attr", attr || undefined, true], ["style", style || undefined, true]]),
			html ? codeBlock(clampedText(html), "xml", "tool-code") : null,
		);
	});
	return {
		label: inspected.url,
		content: h("div", { class: "tool-view tv-inspect" }, ...elements,
			inspected.previewTruncated ? h("div", { class: "tv-note" }, t("truncated")) : null),
		copyText: result?.text,
	};
};

function pageAction(
	view: Pick<ToolView, "icon" | "label" | "argsMeta">,
	options: { input?: boolean; tab?: false; rows: (args: ToolArgs, element: KvRow) => readonly KvRow[] },
	current: (args: ToolArgs) => ToolArgs = (args) => args,
): ToolView {
	const { argsMeta } = view;
	return {
		...view,
		...(argsMeta ? { argsMeta: (args) => argsMeta(current(args)) } : {}),
		resultMeta: (result, argsMeta) => {
			const element = elementLabel(result);
			return element && joined(element, options.input ? argsMeta : undefined);
		},
		body: kvBody((given, result) => {
			const args = current(given);
			const place = args.at ?? args.from ?? args.ref;
			return [
				...options.rows(args, [t("tool.kv.element"), elementLabel(result)]),
				[t(Array.isArray(place) ? "tool.kv.point" : "tool.kv.ref"), placeMeta(place), true],
				...(options.tab === false ? [] : [[t("tool.kv.tab"), typeof args.tabId === "number" ? `#${args.tabId}` : undefined, true] as const]),
			];
		}),
	};
}

export const pageViews: Record<string, ToolView> = {
	page_snapshot: {
		icon: "eye", label: () => t("tool.snapshot"),
		argsMeta: (args) => joined(refOrSelectorMeta(args), typeof args.find === "string" ? `“${clip(args.find, 40)}”` : undefined),
		body: snapshotBody,
		resultMeta: (result) => {
			const snapshot = detailsOf(result, "page_snapshot");
			return snapshot && joined(snapshot.title, t("tool.elements", snapshot.elementCount));
		},
	},
	page_inspect: {
		icon: "code", label: () => t("tool.inspect"),
		argsMeta: refOrSelectorMeta, body: inspectBody,
		resultMeta: (result, argsMeta) => {
			const inspected = detailsOf(result, "page_inspect");
			if (!inspected) return undefined;
			const { matched, elements: { length: shown } } = inspected;
			return joined(argsMeta, shown < matched ? t("tool.inspected", shown, matched) : t("tool.elements", matched));
		},
	},
	page_screenshot: {
		icon: "camera", label: () => t("tool.screenshot"),
		argsMeta: (args) => Array.isArray(args.region) ? `[${args.region.join(", ")}]` : "",
		resultMeta: ({ details }) => {
			const shot = record(record(details)?.screenshot);
			const saved = record(details)?.savedTo;
			return joined(shot && count(shot.width) && count(shot.height) ? `${shot.width}×${shot.height}` : undefined,
				typeof saved === "string" ? saved : undefined);
		},
	},
	page_click: pageAction({ icon: "pointer", label: () => t("tool.click"), argsMeta: at }, { rows: (_args, element) => [element] }, atArgs),
	page_type: pageAction({ icon: "keyboard", label: () => t("tool.type"), argsMeta: quotedTextMeta }, {
		input: true,
		rows: (args, element) => [
			element,
			[t("tool.kv.text"), typeof args.text === "string" ? args.text : undefined],
			[t("tool.kv.submit"), args.submit === true ? t("tool.yes") : undefined],
		],
	}),
	page_select: pageAction({ icon: "list", label: () => t("tool.select"), argsMeta: (args) => String(args.option ?? "") }, {
		input: true,
		rows: (args, element) => [element, [t("tool.kv.option"), typeof args.option === "string" ? args.option : undefined]],
	}),
	page_press: pageAction({
		icon: "keyboard", label: () => t("tool.press"),
		argsMeta: (args) => [...(Array.isArray(args.modifiers) ? args.modifiers : []), args.key ?? ""].join("+"),
	}, {
		input: true,
		rows: (args, element) => [[t("tool.kv.key"), keycaps(args)], element],
	}),
	page_hover: pageAction({ icon: "pointer", label: () => t("tool.hover"), argsMeta: at }, { rows: (_args, element) => [element] }, atArgs),
	page_drag: pageAction({
		icon: "move", label: () => t("tool.drag"),
		argsMeta: ({ from, to }) => [placeMeta(from), placeMeta(to)].filter(Boolean).join(" → "),
	}, {
		rows: ({ to }, element) => [element, [t("tool.kv.dropOn"), placeMeta(to), true]],
	}, dragArgs),
	page_dialog: {
		icon: "alert", label: () => t("tool.dialog"),
		argsMeta: (args) => t(args.accept === true ? "tool.accept" : "tool.dismiss"),
		body: kvBody((args, result) => {
			const data = detailsOf(result, "page_dialog");
			return [
				[t("tool.kv.dialog"), data ? (data.dialog.type === "beforeunload" ? data.dialog.type : `${data.dialog.type}: ${data.dialog.message}`) : undefined],
				[t("tool.kv.answer"), t(args.accept === true ? "tool.accept" : "tool.dismiss")],
				[t("tool.kv.text"), typeof args.text === "string" ? args.text : undefined],
			];
		}),
	},
	page_upload: pageAction({
		icon: "paperclip", label: () => t("tool.upload"),
		argsMeta: (args) => Array.isArray(args.paths) ? args.paths.join(", ") : "",
	}, {
		rows: (args, element) => [element, [t("tool.kv.files"), Array.isArray(args.paths) ? args.paths.join(", ") : undefined]],
	}),
	page_extract: {
		icon: "list", label: () => t("tool.extract"),
		argsMeta: (args) => String(args.selector ?? ""),
		resultMeta: (result, argsMeta) => {
			const data = detailsOf(result, "page_extract");
			return data && joined(argsMeta, t("tool.extracted", data.count, data.matched));
		},
		body: kvBody((args, result) => {
			return [
				[t("tool.kv.target"), String(args.selector ?? "") || undefined, true],
				[t("tool.kv.url"), detailsOf(result, "page_extract")?.url, true],
			];
		}),
	},
	page_wait: {
		icon: "refresh", label: () => t("tool.wait"),
		argsMeta: (args) => String(args.selector ?? args.text ?? (args.timeoutMs ? `${args.timeoutMs} ms` : "")),
		resultMeta: (result, argsMeta) => {
			const data = detailsOf(result, "page_wait");
			return data && joined(argsMeta, t(data.ok ? "tool.ready" : "tool.timedOut"));
		},
		body: kvBody((args, result) => {
			const data = detailsOf(result, "page_wait");
			return [
				[t("tool.kv.target"), String(args.selector ?? args.text ?? "") || undefined, Boolean(args.selector)],
				[t("tool.kv.status"), data && t(data.ok ? "tool.ready" : "tool.timedOut")],
				[t("tool.kv.detail"), data?.detail],
			];
		}),
	},
	page_scroll: pageAction({
		icon: "scroll", label: () => t("tool.scroll"),
		argsMeta: (args) => at(args) ?? (args.pixels ? `${args.pixels}px` : ""),
	}, {
		tab: false,
		rows: (args, element) => [element, [t("tool.kv.scroll"), typeof args.pixels === "number" ? `${args.pixels}px` : undefined, true]],
	}, atArgs),
};
