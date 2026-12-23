import { atArgs, dragArgs } from "../../contracts/tool-args.ts";
import { clip } from "../../lib/text.ts";
import { t } from "../i18n/index.ts";
import { codeBlock } from "../tool-highlight.ts";
import { h } from "../ui.ts";
import { clampedText, count, detailsOf, joined, kvBody, type KvRow, kvRows, record, type ToolArgs, type ToolBodyView, type ToolResult, type ToolView } from "./view.ts";

const refOrSelectorMeta = (args: ToolArgs): string => String(args.ref ?? args.selector ?? "");
const TYPED_META_CHARS = 40;
const quotedTextMeta = (args: ToolArgs): string => `“${clip(String(args.text ?? ""), TYPED_META_CHARS)}”`;

const placeMeta = (place: unknown) => (Array.isArray(place) ? place.join(", ") : typeof place === "string" ? place : undefined);
const at = (args: ToolArgs) => placeMeta(args.at);

const elementLabel = (result: ToolResult | undefined): string | undefined => {
	const element = record(record(result?.details)?.element);
	if (!element || typeof element.role !== "string" || typeof element.name !== "string") return undefined;
	return element.name ? `${clip(element.name, 40)} (${element.role})` : element.role;
};

const snapshotBody = (_args: ToolArgs, result?: ToolResult): ToolBodyView | undefined => {
	const snapshot = detailsOf(result, "page_snapshot");
	if (!snapshot) return undefined;
	const shown = snapshot.elements ?? [];
	const content = h("div", { class: "tool-view" },
		h("div", { class: "tv-url" }, snapshot.url),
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
	return { content, copyText: result?.text };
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
		content: h("div", { class: "tool-view tv-inspect" }, h("div", { class: "tv-url" }, inspected.url), ...elements,
			inspected.previewTruncated ? h("div", { class: "tv-note" }, t("truncated")) : null),
		copyText: result?.text,
	};
};

function pageAction(
	view: Pick<ToolView, "icon" | "label" | "argsMeta">,
	options: { input?: true; tab?: false; rows?: (args: ToolArgs) => readonly KvRow[]; current?: (args: ToolArgs) => ToolArgs } = {},
): ToolView {
	const { argsMeta } = view;
	const { current = (args) => args } = options;
	return {
		...view,
		...(argsMeta ? { argsMeta: (args) => argsMeta(current(args)) } : {}),
		resultMeta: (result, argsMeta) => {
			const element = elementLabel(result);
			return element && joined(element, options.input ? argsMeta : undefined);
		},
		body: kvBody((given) => {
			const args = current(given);
			const place = args.at ?? args.from ?? args.ref;
			return [
				...(options.rows?.(args) ?? []),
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
	page_click: pageAction({ icon: "pointer", label: () => t("tool.click"), argsMeta: at }, { current: atArgs }),
	page_type: pageAction({ icon: "keyboard", label: () => t("tool.type"), argsMeta: quotedTextMeta }, {
		input: true,
		rows: (args) => [
			[t("tool.kv.text"), typeof args.text === "string" && args.text.length > TYPED_META_CHARS ? args.text : undefined],
			[t("tool.kv.submit"), args.submit === true ? t("tool.yes") : undefined],
		],
	}),
	page_select: pageAction({ icon: "list", label: () => t("tool.select"), argsMeta: (args) => String(args.option ?? "") }, { input: true }),
	page_press: pageAction({
		icon: "keyboard", label: () => t("tool.press"),
		argsMeta: (args) => [...(Array.isArray(args.modifiers) ? args.modifiers : []), args.key ?? ""].join("+"),
	}, { input: true }),
	page_hover: pageAction({ icon: "pointer", label: () => t("tool.hover"), argsMeta: at }, { current: atArgs }),
	page_drag: pageAction({
		icon: "move", label: () => t("tool.drag"),
		argsMeta: ({ from, to }) => [placeMeta(from), placeMeta(to)].filter(Boolean).join(" → "),
	}, { current: dragArgs, rows: ({ to }) => [[t("tool.kv.dropOn"), placeMeta(to), true]] }),
	page_dialog: {
		icon: "alert", label: () => t("tool.dialog"),
		argsMeta: (args) => t(args.accept === true ? "tool.accept" : "tool.dismiss"),
		body: kvBody((args, result) => {
			const data = detailsOf(result, "page_dialog");
			return [
				[t("tool.kv.dialog"), data ? (data.dialog.type === "beforeunload" ? data.dialog.type : `${data.dialog.type}: ${data.dialog.message}`) : undefined],
				[t("tool.kv.text"), typeof args.text === "string" ? args.text : undefined],
			];
		}),
	},
	page_upload: pageAction({
		icon: "paperclip", label: () => t("tool.upload"),
		argsMeta: (args) => Array.isArray(args.paths) ? args.paths.join(", ") : "",
	}, { input: true }),
	page_extract: {
		icon: "list", label: () => t("tool.extract"),
		argsMeta: (args) => String(args.selector ?? ""),
		resultMeta: (result, argsMeta) => {
			const data = detailsOf(result, "page_extract");
			return data && joined(argsMeta, t("tool.extracted", data.count, data.matched));
		},
		body: kvBody((_args, result) => [[t("tool.kv.url"), detailsOf(result, "page_extract")?.url, true]]),
	},
	page_wait: {
		icon: "clock", label: () => t("tool.wait"),
		argsMeta: (args) => String(args.selector ?? args.text ?? (args.timeoutMs ? `${args.timeoutMs} ms` : "")),
		resultMeta: (result, argsMeta) => {
			const data = detailsOf(result, "page_wait");
			return data && joined(argsMeta, t(data.ok ? "tool.ready" : "tool.timedOut"));
		},
		body: kvBody((_args, result) => [[t("tool.kv.detail"), detailsOf(result, "page_wait")?.detail]]),
	},
	page_scroll: pageAction({
		icon: "scroll", label: () => t("tool.scroll"),
		argsMeta: (args) => at(args) ?? (args.pixels ? `${args.pixels}px` : ""),
	}, {
		current: atArgs,
		tab: false,
		rows: (args) => [[t("tool.kv.scroll"), typeof args.pixels === "number" ? `${args.pixels}px` : undefined, true]],
	}),
};
