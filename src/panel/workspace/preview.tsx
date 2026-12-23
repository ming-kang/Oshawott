import { computed, defineComponent, onBeforeUnmount, shallowRef, watch, type PropType } from "vue";
import type { OpenedFile } from "../../contracts/workspace.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { shownName } from "../../lib/attachments.ts";
import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import { isWithin, nameOf, WORKSPACE } from "../../lib/workspace-path.ts";
import { Icon, NativeView } from "../components.tsx";
import type { PanelController } from "../controller.ts";
import { previewKind } from "../file-preview.ts";
import { t } from "../i18n/index.ts";
import { prettyJson } from "../json.ts";
import { MarkdownView } from "../markdown-dom.ts";
import { codeBlock } from "../tool-highlight.ts";
import { download, errorMessage, toast, useAction } from "../ui.ts";

const MAX_PREVIEW_BYTES = 256 * 1024;
// Chromium's time to wrap a line grows with the square of its length: a minute for 256,000 characters.
const UNWRAPPABLE = /[^\n]{10000}/;

type Preview =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "markdown"; view: MarkdownView; truncated: boolean }
	| { status: "text"; text: string; language?: string; truncated: boolean }
	| { status: "image" | "audio" | "video"; url: string }
	| { status: "binary" };

async function previewOf(file: OpenedFile, blob: Blob): Promise<Preview> {
	const head = new Uint8Array(await blob.slice(0, MAX_PREVIEW_BYTES).arrayBuffer());
	const kind = previewKind(file.path, head);
	if (kind.type === "binary") return { status: "binary" };
	if (kind.type !== "text") return { status: kind.type, url: URL.createObjectURL(blob.slice(0, blob.size, kind.mime)) };
	const truncated = blob.size > MAX_PREVIEW_BYTES;
	const text = new TextDecoder().decode(head);
	const json = prettyJson(text);
	if (/\.(?:md|markdown)$/i.test(file.path)) return { status: "markdown", view: new MarkdownView(text), truncated };
	return json === undefined ? { status: "text", text, language: kind.language, truncated } : { status: "text", text: json, language: "json", truncated };
}

function release(preview: Preview) {
	if ("url" in preview) URL.revokeObjectURL(preview.url);
	else if (preview.status === "markdown") preview.view.dispose();
}

export const FileSheet = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		file: { type: Object as PropType<OpenedFile>, required: true },
		/** Reads the file's latest state; null once it is gone. */
		reopen: { type: Function as PropType<() => Promise<OpenedFile | null>>, required: true },
		fromChat: Boolean,
	},
	setup(props) {
		const { controller } = props;
		const { workspace, overlays } = controller;
		const file = shallowRef(props.file);
		const preview = shallowRef<Preview>({ status: "loading" });
		const block = computed(() => preview.value.status === "text" ? codeBlock(preview.value.text, preview.value.language, UNWRAPPABLE.test(preview.value.text) ? "unwrapped" : undefined) : undefined);
		const { pending, run } = useAction();
		let revision = 0;
		const show = (next: Preview) => {
			release(preview.value);
			preview.value = next;
		};
		watch(file, async (opened) => {
			const ticket = ++revision;
			const next = await workspace.blob(opened).then((blob) => previewOf(opened, blob)).catch((error): Preview => ({ status: "error", message: errorMessage(error) }));
			if (ticket === revision) show(next);
			else release(next);
		}, { immediate: true });
		watch(() => workspace.usage.value?.revision, async () => {
			const latest = await props.reopen().catch(() => null);
			if (latest && JSON.stringify(latest) !== JSON.stringify(file.value)) file.value = latest;
		});
		onBeforeUnmount(() => {
			revision++;
			release(preview.value);
		});

		const keep = () => run(async () => {
			const path = await controller.session.opened.keepFile({ path: file.value.path, name: shownName(file.value.path) }, BACKGROUND_CONTEXT);
			toast(t("workspace.saved", nameOf(path)));
		});
		const save = () => run(async () => download(await workspace.blob(file.value), shownName(file.value.path)));
		const action = (id: string, icon: Parameters<typeof Icon>[0]["name"], label: string, act: () => unknown) => (
			<button class="icon-btn" type="button" data-action={id} title={label} aria-label={label} disabled={pending.value} onClick={() => void act()}><Icon name={icon} size={17} /></button>
		);
		return () => {
			const { path, size } = file.value;
			const name = shownName(path);
			const shared = isWithin(WORKSPACE, path);
			const shown = preview.value;
			return (
				<section class="sheet" id="file" aria-label={name} data-path={path}>
					<div class="panel-head">
						<button class="icon-btn" id="file-back" type="button" title={t("back")} aria-label={t("back")} onClick={() => overlays.close()}><Icon name="back" size={18} /></button>
						<span class="panel-title" title={shared ? path : name}>{name}<small>{formatBytes(size)}</small></span>
						{shared ? action("mention", "mention", t("workspace.mention"), () => controller.mention([{ path, kind: "file" }])) : action("keep", "folderPlus", t("workspace.save"), keep)}
						{shared && props.fromChat && action("show", "folder", t("workspace.show"), () => controller.showInWorkspace(path))}
						{action("download", "download", t("workspace.download"), save)}
					</div>
					<div class="file-preview" data-status={shown.status}>
						{shown.status === "loading" && <div class="file-preview-state"><span class="spinner" /></div>}
						{shown.status === "error" && <div class="file-preview-state error" role="alert"><Icon name="alert" size={14} /><span>{shown.message}</span></div>}
						{shown.status === "image" && <img src={shown.url} alt={name} />}
						{shown.status === "audio" && <audio src={shown.url} controls />}
						{shown.status === "video" && <video src={shown.url} controls />}
						{shown.status === "text" && <NativeView element={block.value!} />}
						{shown.status === "markdown" && <div class="file-preview-markdown" onClick={(event) => controller.followFileLink(event)}>
							<NativeView element={shown.view.element} />
						</div>}
						{"truncated" in shown && shown.truncated && <div class="file-preview-note">{t("truncated")}</div>}
						{shown.status === "binary" && <div class="file-preview-state">{t("workspace.noPreview")}</div>}
					</div>
				</section>
			);
		};
	},
});
