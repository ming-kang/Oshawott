import { prettyJson } from "./json.ts";
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from "vue";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { blobPart, formatBytes } from "../lib/bytes.ts";
import { MAX_CHAT_FILE_BYTES, MAX_FILE_BYTES } from "../lib/file-limits.ts";
import { Icon, NativeView } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { previewKind } from "./file-preview.ts";
import type { ChatRef } from "./session.ts";
import { t } from "./i18n/index.ts";
import { MarkdownView } from "./markdown-dom.ts";
import { codeBlock } from "./tool-highlight.ts";
import { errorMessage, toast, useAction } from "./ui.ts";

const context = BACKGROUND_CONTEXT;
type FileInfo = Awaited<ReturnType<ChatRef["files"]>>[number];
const MAX_PREVIEW_BYTES = 256 * 1024;

type PreviewState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "markdown"; view: MarkdownView; truncated: boolean }
	| { status: "text"; text: string; language?: string; truncated: boolean }
	| { status: "image"; url: string }
	| { status: "binary" };

const FilePreview = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		source: { type: Object as PropType<ChatRef>, required: true }, file: { type: Object as PropType<FileInfo>, required: true },
	},
	setup(props) {
		const state = shallowRef<PreviewState>({ status: "loading" });
		let disposed = false;
		let objectUrl: string | undefined;
		const block = computed(() => state.value.status === "text" ? codeBlock(state.value.text, state.value.language) : undefined);
		onMounted(() => void (async () => {
			try {
				const bytes = await props.source.readFile({ path: props.file.path }, context);
				if (disposed) return;
				const kind = previewKind(props.file.path, bytes);
				if (kind.type === "image") {
					objectUrl = URL.createObjectURL(new Blob([blobPart(bytes)], { type: kind.mime }));
					state.value = { status: "image", url: objectUrl };
				} else if (kind.type === "text") {
					const truncated = bytes.length > MAX_PREVIEW_BYTES;
					const text = new TextDecoder().decode(truncated ? bytes.subarray(0, MAX_PREVIEW_BYTES) : bytes);
					const language = kind.language;
					const parsed = prettyJson(text);
					if (/\.(?:md|markdown)$/i.test(props.file.path)) state.value = { status: "markdown", view: new MarkdownView(text), truncated };
					else if (parsed !== undefined) state.value = { status: "text", text: parsed, language: "json", truncated };
					else state.value = { status: "text", text, language, truncated };
				} else {
					state.value = { status: "binary" };
				}
			} catch (error) {
				state.value = { status: "error", message: errorMessage(error) };
			}
		})());
		onBeforeUnmount(() => {
			disposed = true;
			if (objectUrl) URL.revokeObjectURL(objectUrl);
			if (state.value.status === "markdown") state.value.view.dispose();
		});
		return () => (
			<div class="file-preview" data-status={state.value.status}>
				{state.value.status === "loading" && <div class="file-preview-state"><span class="spinner" /></div>}
				{state.value.status === "error" && <div class="file-preview-state error" role="alert"><Icon name="alert" size={14} /><span>{state.value.message}</span></div>}
				{state.value.status === "image" && <img class="file-preview-image" src={state.value.url} alt={props.file.path} />}
				{state.value.status === "text" && <NativeView element={block.value!} />}
				{state.value.status === "markdown" && <div class="file-preview-markdown" onClick={(event) => props.controller.followFileLink(event)}>
					<NativeView element={state.value.view.element} />
				</div>}
				{(state.value.status === "text" || state.value.status === "markdown") && state.value.truncated && <div class="file-preview-note">{t("truncated")}</div>}
				{state.value.status === "binary" && <div class="file-preview-state">{t("files.noPreview")}</div>}
			</div>
		);
	},
});

const FileRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		source: { type: Object as PropType<ChatRef>, required: true }, file: { type: Object as PropType<FileInfo>, required: true },
		expanded: Boolean, selected: Boolean, uploading: Boolean,
		onSelect: { type: Function as PropType<() => void>, required: true },
		onToggle: { type: Function as PropType<() => void>, required: true },
		onRemove: { type: Function as PropType<(event: MouseEvent) => void>, required: true },
	},
	setup(props) {
		const { pending: downloading, run: runDownload } = useAction();
		const save = () => runDownload(() => props.controller.downloadFile(props.file.path));
		const insert = () => {
			props.controller.overlays.close(false);
			props.controller.composer.insertText(`/workspace/${props.file.path}`);
		};
		return () => (
			<div class="file-row" role="listitem" data-path={props.file.path}>
				<div class="file-line">
					<input class="file-select" type="checkbox" checked={props.selected} aria-label={t("files.select", props.file.path)} onChange={props.onSelect} />
					<button class="file-info" type="button" title={props.file.path} aria-label={`${t("files.preview")}: ${props.file.path}`}
						aria-expanded={props.expanded} onClick={() => props.onToggle()}>
						<span class="file-path">{props.file.path}</span>
						<span class="file-size">{formatBytes(props.file.size)}</span>
					</button>
					<div class="file-actions">
						<button class="icon-btn small file-insert" type="button" title={t("files.insert")} aria-label={`${t("files.insert")}: ${props.file.path}`}
							disabled={downloading.value || props.uploading} onClick={insert}><Icon name="insert" size={15} /></button>
						<button class="icon-btn small file-download" type="button" title={t("files.download")} aria-label={`${t("files.download")}: ${props.file.path}`}
							disabled={downloading.value} onClick={() => void save()}><Icon name="download" size={16} /></button>
						<button class="icon-btn small file-remove" type="button" title={t("delete")} aria-haspopup="dialog"
							aria-label={`${t("delete")}: ${props.file.path}`} disabled={downloading.value || props.uploading} onClick={props.onRemove}>
							<Icon name="trash" size={15} />
						</button>
					</div>
				</div>
				{props.expanded && <FilePreview controller={props.controller} source={props.source} file={props.file} />}
			</div>
		);
	},
});

export const FilesSheet = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true }, preview: String },
	setup(props) {
		const source = props.controller.session.chat;
		if (!source) throw new Error("The chat is not open.");
		const files = shallowRef<readonly FileInfo[]>([]);
		const used = computed(() => files.value.reduce((sum, file) => sum + file.size, 0));
		const selected = shallowRef(new Set<string>());
		const picker = shallowRef<HTMLInputElement>();
		const progress = shallowRef("");
		const failures = shallowRef<string[]>([]);
		const uploading = computed(() => !!progress.value);
		props.controller.overlays.protectSheet(() => false, () => uploading.value);
		const loading = shallowRef(true);
		const error = shallowRef("");
		const previewPath = shallowRef(props.preview);
		const list = shallowRef<HTMLElement>();
		let revision = 0;
		let disposed = false;
		const refresh = async () => {
			const ticket = ++revision;
			loading.value = true;
			error.value = "";
			try {
				const result = await source.files(context);
				if (disposed || ticket !== revision) return;
				const previous = new Map(files.value.map((file) => [file.path, file]));
				selected.value = new Set(result.filter(({ path, size, mtimeMs }) => {
					const old = previous.get(path);
					return selected.value.has(path) && old?.size === size && old.mtimeMs === mtimeMs;
				}).map((file) => file.path));
				files.value = result;
			} catch (reason) {
				if (!disposed && ticket === revision) error.value = errorMessage(reason);
			} finally {
				if (!disposed && ticket === revision) loading.value = false;
			}
		};
		const upload = async () => {
			const input = picker.value!;
			const batch = Array.from(input.files ?? []);
			input.value = "";
			if (!batch.length || uploading.value) return;
			const errors: string[] = [];
			failures.value = [];
			try {
				for (const [index, file] of batch.entries()) {
					if (disposed) return;
					progress.value = t("files.uploading", index + 1, batch.length);
					try {
						if (file.size > MAX_FILE_BYTES) throw new Error(t("files.tooLarge", formatBytes(MAX_FILE_BYTES)));
						const data = new Uint8Array(await file.arrayBuffer());
						const result = await source.uploadFile({ name: file.name, data }, context);
						if (result !== "uploaded") errors.push(`${file.name}: ${t(`files.${result}`)}`);
					} catch (reason) {
						errors.push(`${file.name}: ${errorMessage(reason)}`);
					}
				}
				failures.value = errors;
				await refresh();
			} finally {
				progress.value = "";
			}
		};
		const toggle = (path: string) => {
			const next = new Set(selected.value);
			if (!next.delete(path)) next.add(path);
			selected.value = next;
		};
		const allSelected = computed(() => selected.value.size === files.value.length);
		const toggleAll = () => {
			selected.value = allSelected.value ? new Set() : new Set(files.value.map((file) => file.path));
		};
		const remove = (event: MouseEvent, targets: readonly FileInfo[]) => {
			const several = targets.length > 1;
			props.controller.overlays.confirm(event, {
				subject: t("deleteTitle", several ? t("files.count", targets.length) : targets[0]!.path), action: t("delete"),
				content: several ? () => <ul class="files-targets">{targets.map(({ path }) => <li key={path}><bdi>{path}</bdi></li>)}</ul> : undefined,
				run: async () => {
					if (!await source.removeFiles({ files: [...targets] }, context)) throw new Error(t("files.changed"));
					await refresh();
				},
			});
		};
		onMounted(async () => {
			await refresh();
			if (disposed || error.value || !props.preview) return;
			if (!files.value.some((file) => file.path === props.preview)) return toast(t("files.missing", props.preview), "error");
			await nextTick();
			list.value?.querySelector(`[data-path="${CSS.escape(props.preview)}"]`)?.scrollIntoView({ block: "start" });
		});
		onBeforeUnmount(() => { disposed = true; revision++; });
		watch(props.controller.store.busy, (busy, wasBusy) => { if (wasBusy && !busy) void refresh(); });
		return () => (
			<section class="sheet" id="files" role="dialog" aria-modal="true" aria-label={t("files.title")}>
				<div class="panel-head">
					<button class="icon-btn" id="files-back" type="button" disabled={uploading.value} title={t("back")} aria-label={t("back")} onClick={() => props.controller.overlays.close()}><Icon name="back" size={18} /></button>
					<span class="panel-title">{t("files.title")}</span>
					<input hidden type="file" multiple ref={picker} id="files-input" onChange={() => void upload()} />
					<button class="btn small ghost" id="files-upload" type="button" disabled={uploading.value} onClick={() => picker.value?.click()}>
						<Icon name="plus" size={15} />{t("files.upload")}
					</button>
					<button class="icon-btn" id="files-refresh" type="button" title={t("files.refresh")} aria-label={t("files.refresh")}
						disabled={loading.value || uploading.value} onClick={() => void refresh()}><Icon name="refresh" size={18} /></button>
				</div>
				<div class="sheet-body files-body">
					{!error.value && (files.value.length > 0 || uploading.value) && <div class="files-toolbar">
						{files.value.length > 0 && <label>
							<input id="files-select-all" type="checkbox" checked={allSelected.value} indeterminate={selected.value.size > 0 && !allSelected.value}
								onChange={toggleAll} />{t("selectAll")}
						</label>}
						{uploading.value ? <span role="status">{progress.value}</span> : selected.value.size > 0 && (
							<button type="button" class="btn small danger" id="files-delete-selected" aria-haspopup="dialog" disabled={loading.value}
								onClick={(event) => remove(event, files.value.filter((file) => selected.value.has(file.path)))}>{t("files.deleteSelected", selected.value.size)}</button>
						)}
					</div>}
					{!error.value && used.value >= MAX_CHAT_FILE_BYTES * 0.9 && <div class="files-warning" role="status">
						{t("files.usage", formatBytes(used.value), formatBytes(MAX_CHAT_FILE_BYTES))}
					</div>}
					{failures.value.length > 0 && <ul class="files-targets files-warning" role="alert">{failures.value.map((message) => <li>{message}</li>)}</ul>}
					<div class="file-list" id="file-list" role="list" ref={list} aria-busy={loading.value}>
						{error.value ? <div class="files-error" role="alert"><Icon name="alert" size={18} /><span>{error.value}</span></div>
							: files.value.length ? files.value.map((file) => (
								<FileRow controller={props.controller} source={source} file={file} key={`${file.path}:${file.mtimeMs}:${file.size}`}
									selected={selected.value.has(file.path)} uploading={uploading.value} onSelect={() => toggle(file.path)} onRemove={(event) => remove(event, [file])}
									expanded={previewPath.value === file.path}
									onToggle={() => { previewPath.value = previewPath.value === file.path ? undefined : file.path; }} />
							))
								: !loading.value && <div class="files-empty" role="status"><Icon name="folder" size={30} /><strong>{t("files.empty")}</strong></div>}
					</div>
				</div>
			</section>
		);
	},
});
