import { prettyJson } from "./json.ts";
import { computed, defineComponent, onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from "vue";
import { MAX_FILE_BYTES } from "../contracts/chat.ts";
import { MAX_CHAT_FILE_BYTES } from "../lib/attachments.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { blobPart, formatBytes } from "../lib/bytes.ts";
import { Icon, NativeView } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { previewKind } from "./file-preview.ts";
import type { ChatRef } from "./session.ts";
import { language, t } from "./i18n/index.ts";
import { codeBlock } from "./tool-highlight.ts";
import { download, errorMessage, toast, useAction } from "./ui.ts";

const context = BACKGROUND_CONTEXT;
let dateFormat: Intl.DateTimeFormat | undefined;
type FileInfo = Awaited<ReturnType<ChatRef["files"]>>[number];
const MAX_PREVIEW_BYTES = 256 * 1024;

type PreviewState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "text"; text: string; language?: string; truncated: boolean }
	| { status: "image"; url: string }
	| { status: "binary" };

const FilePreview = defineComponent({
	props: {
		source: { type: Object as PropType<ChatRef>, required: true }, file: { type: Object as PropType<FileInfo>, required: true },
		onDownload: { type: Function as PropType<() => void>, required: true },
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
					if (parsed !== undefined) state.value = { status: "text", text: parsed, language: "json", truncated };
					else state.value = { status: "text", text, language, truncated };
				} else {
					state.value = { status: "binary" };
				}
			} catch (error) {
				state.value = { status: "error", message: errorMessage(error) };
			}
		})());
		onBeforeUnmount(() => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); });
		return () => (
			<div class="file-preview" data-status={state.value.status}>
				{state.value.status === "loading" && <div class="file-preview-state"><span class="spinner" /></div>}
				{state.value.status === "error" && <div class="file-preview-state error" role="alert"><Icon name="alert" size={14} /><span>{state.value.message}</span></div>}
				{state.value.status === "image" && <img class="file-preview-image" src={state.value.url} alt={props.file.path} />}
				{state.value.status === "text" && <>
					<NativeView element={block.value!} />
					{state.value.truncated && <div class="file-preview-note">{t("files.truncated")}</div>}
				</>}
				{state.value.status === "binary" && (
					<div class="file-preview-state">
						<Icon name="file" size={14} /><span class="file-preview-note-text">{t("files.noPreview")}</span>
						<button class="btn small file-preview-download" type="button" onClick={() => props.onDownload()}><Icon name="download" size={13} />{t("files.download")}</button>
					</div>
				)}
			</div>
		);
	},
});

const FileRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		source: { type: Object as PropType<ChatRef>, required: true }, file: { type: Object as PropType<FileInfo>, required: true },
		refresh: { type: Function as PropType<() => Promise<void>>, required: true },
		expanded: Boolean, selected: Boolean, uploading: Boolean,
		onSelect: { type: Function as PropType<() => void>, required: true },
		onToggle: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const { pending: downloading, run: runDownload } = useAction();
		const formatDate = dateFormat ??= new Intl.DateTimeFormat(language(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
		const save = () => runDownload(async () => {
			const bytes = await props.source.readFile({ path: props.file.path }, context);
			download(bytes, props.file.path.split("/").at(-1) || "download");
			toast(t("files.downloadStarted"));
		});
		const insert = () => {
			props.controller.overlays.close(false);
			props.controller.composer.insertText(`/workspace/${props.file.path}`);
		};
		const remove = (event: MouseEvent) => {
			const { file, source } = props;
			props.controller.overlays.confirm(event, {
				subject: file.path, message: t("files.deleteHint"), action: t("files.remove"),
				run: async () => {
					if (!await source.removeFiles({ files: [file] }, context)) throw new Error(t("files.changed"));
					toast(t("files.removed", file.path));
					await props.refresh();
				},
			});
		};
		return () => (
			<div class="file-row" role="listitem" data-path={props.file.path}>
				<div class="file-line">
					<input class="file-select" type="checkbox" checked={props.selected} aria-label={t("files.select", props.file.path)} onChange={props.onSelect} />
					<button class="file-info" type="button" title={t("files.preview")} aria-label={`${t("files.preview")}: ${props.file.path}`}
						aria-expanded={props.expanded} onClick={() => props.onToggle()}>
						<span class="file-path" title={props.file.path}>{props.file.path}</span>
						<span class="file-meta"><span>{formatBytes(props.file.size)}</span><time datetime={new Date(props.file.mtimeMs).toISOString()}>{formatDate.format(props.file.mtimeMs)}</time></span>
					</button>
					<div class="file-actions">
						<button class="icon-btn small file-insert" type="button" title={t("files.insert")} aria-label={`${t("files.insert")}: ${props.file.path}`}
							disabled={downloading.value || props.uploading} onClick={insert}><Icon name="insert" size={15} /></button>
						<button class="icon-btn small file-download" type="button" title={t("files.download")} aria-label={`${t("files.download")}: ${props.file.path}`}
							disabled={downloading.value} onClick={() => void save()}><Icon name="download" size={16} /></button>
						<button class="icon-btn small file-remove" type="button" title={t("files.remove")} aria-haspopup="dialog"
							aria-label={`${t("files.remove")}: ${props.file.path}`} disabled={downloading.value || props.uploading} onClick={remove}>
							<Icon name="trash" size={15} />
						</button>
					</div>
				</div>
				{props.expanded && <FilePreview source={props.source} file={props.file} onDownload={() => void save()} />}
			</div>
		);
	},
});

export const FilesSheet = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const source = props.controller.session.chat;
		if (!source) throw new Error("The chat is not open.");
		const files = shallowRef<readonly FileInfo[]>([]);
		const used = computed(() => files.value.reduce((sum, file) => sum + file.size, 0));
		const selected = shallowRef(new Set<string>());
		const picker = shallowRef<HTMLInputElement>();
		const uploadHint = t("files.uploadHint", formatBytes(MAX_FILE_BYTES));
		const progress = shallowRef("");
		const failures = shallowRef<string[]>([]);
		const uploading = computed(() => !!progress.value);
		props.controller.overlays.protectSheet(() => false, () => uploading.value);
		const loading = shallowRef(true);
		const error = shallowRef("");
		const previewPath = shallowRef<string>();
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
				if (errors.length < batch.length) toast(t("files.uploaded", batch.length - errors.length));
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
		const removeSelected = (event: MouseEvent) => {
			const targets = files.value.filter((file) => selected.value.has(file.path));
			props.controller.overlays.confirm(event, {
				subject: t("files.deleteSelected", targets.length), message: t("files.batchHint"), action: t("files.delete"),
				content: () => <ul class="files-targets">{targets.map(({ path }) => <li key={path}><bdi>{path}</bdi></li>)}</ul>,
				run: async () => {
					if (!await source.removeFiles({ files: targets }, context)) throw new Error(t("files.changed"));
					selected.value = new Set();
					toast(t("files.deleted", targets.length));
					await refresh();
				},
			});
		};
		onMounted(() => void refresh());
		onBeforeUnmount(() => { disposed = true; revision++; });
		watch(props.controller.store.busy, (busy, wasBusy) => { if (wasBusy && !busy) void refresh(); });
		return () => (
			<section class="sheet" id="files" role="dialog" aria-modal="true" aria-label={t("files.title")}>
				<div class="panel-head">
					<button class="icon-btn" id="files-back" type="button" disabled={uploading.value} title={t("files.back")} aria-label={t("files.back")} onClick={() => props.controller.overlays.close()}><Icon name="back" size={18} /></button>
					<span class="panel-title" title="/workspace">{t("files.title")}</span>
					<input hidden type="file" multiple ref={picker} id="files-input" onChange={() => void upload()} />
					<button class="btn small ghost" id="files-upload" type="button" disabled={uploading.value} title={uploadHint}
						aria-description={uploadHint} onClick={() => picker.value?.click()}>
						<Icon name="plus" size={15} />{t("files.upload")}
					</button>
					<button class="icon-btn" id="files-refresh" type="button" title={t("files.refresh")} aria-label={t("files.refresh")}
						disabled={loading.value || uploading.value} onClick={() => void refresh()}><Icon name="refresh" size={18} /></button>
				</div>
				<div class="sheet-body files-body">
					{!error.value && <div class="files-toolbar">
						{files.value.length > 0 && <label>
							<input id="files-select-all" type="checkbox" checked={allSelected.value} indeterminate={selected.value.size > 0 && !allSelected.value}
								onChange={toggleAll} />{t("files.all")}
						</label>}
						{selected.value.size > 0 && !uploading.value ? (
							<button type="button" class="btn small danger" id="files-delete-selected" aria-haspopup="dialog"
								disabled={loading.value} onClick={removeSelected}>{t("files.deleteSelected", selected.value.size)}</button>
						) : <div class="files-summary" role="status">
							{progress.value || (loading.value ? t("files.loading") : files.value.length > 0 && t("files.count", files.value.length, formatBytes(used.value), formatBytes(MAX_CHAT_FILE_BYTES)))}
						</div>}
					</div>}
					{!error.value && used.value >= MAX_CHAT_FILE_BYTES * 0.9 && <div class="files-warning" role="status">
						{t(used.value >= MAX_CHAT_FILE_BYTES ? "files.full" : "files.near")}
					</div>}
					{failures.value.length > 0 && <ul class="files-targets files-warning" role="alert">{failures.value.map((message) => <li>{message}</li>)}</ul>}
					<div class="file-list" id="file-list" role="list" aria-busy={loading.value}>
						{error.value ? <div class="files-error" role="alert"><Icon name="alert" size={18} /><span>{error.value}</span></div>
							: files.value.length ? files.value.map((file) => (
								<FileRow controller={props.controller} source={source} file={file} refresh={refresh} key={`${file.path}:${file.mtimeMs}:${file.size}`}
									selected={selected.value.has(file.path)} uploading={uploading.value} onSelect={() => toggle(file.path)}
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
