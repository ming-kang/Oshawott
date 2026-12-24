import { computed, defineComponent, nextTick, shallowRef, watch, type PropType } from "vue";
import type { WorkspaceEntry } from "../../contracts/workspace.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { nameOf, parentOf, WORKSPACE } from "../../lib/workspace-path.ts";
import { Icon, NameForm } from "../components.tsx";
import type { PanelController } from "../controller.ts";
import { language, t } from "../i18n/index.ts";
import { ActionMenu, type MenuAction } from "../menus.tsx";
import { toastError } from "../ui.ts";
import type { SortKey } from "./state.ts";
import { droppedFiles, type LocalFile, pickedFiles } from "./uploads.ts";

const PAGE = 300;
const NEARLY_FULL = 0.9;
const SORT_KEYS: readonly SortKey[] = ["name", "time", "size"];

function shortDate(ms: number): string {
	const date = new Date(ms);
	const now = new Date();
	const options: Intl.DateTimeFormatOptions = date.toDateString() === now.toDateString() ? { hour: "2-digit", minute: "2-digit" }
		: { month: "short", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) };
	return new Intl.DateTimeFormat(language(), options).format(date);
}

const stemLength = ({ path, kind }: WorkspaceEntry) => {
	const name = nameOf(path);
	const dot = name.lastIndexOf(".");
	return kind === "file" && dot > 0 ? dot : name.length;
};

export const UploadStrip = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { uploads } = props.controller.workspace;
		return () => {
			const progress = uploads.progress.value;
			const failures = uploads.failures.value;
			if (!progress && !failures.length) return null;
			return (
				<div class="upload-strip">
					{progress && <div class="upload-progress">
						<span class="upload-name">{t("workspace.uploading", Math.min(progress.done + 1, progress.count), progress.count)} · {progress.name}</span>
						<button class="icon-btn small" type="button" data-action="cancel-upload" title={t("cancel")} aria-label={t("cancel")} onClick={() => uploads.cancel()}><Icon name="x" size={14} /></button>
						<div class="bar" role="progressbar" aria-label={t("workspace.upload")} aria-valuenow={Math.round(progress.part * 100)}><span style={{ width: `${progress.part * 100}%` }} /></div>
					</div>}
					{failures.length > 0 && <div class="upload-failures" role="alert">
						<ul>{failures.map(({ name, message }) => <li>{message.includes(name) ? message : `${name}: ${message}`}</li>)}</ul>
						<button class="icon-btn small" type="button" title={t("attachments.dismiss")} aria-label={t("attachments.dismiss")} onClick={() => { uploads.failures.value = []; }}><Icon name="x" size={14} /></button>
					</div>}
				</div>
			);
		};
	},
});

const EntryRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		entry: { type: Object as PropType<WorkspaceEntry>, required: true },
		selected: Boolean, renaming: Boolean, showFolder: Boolean,
		onSelect: { type: Function as PropType<(event: MouseEvent) => void>, required: true },
		onRename: { type: Function as PropType<(renaming: boolean) => void>, required: true },
	},
	setup(props) {
		const { controller } = props;
		const { workspace, overlays } = controller;
		const more = shallowRef<HTMLButtonElement>();
		const name = computed(() => nameOf(props.entry.path));
		const open = (event: MouseEvent) => {
			if (event.ctrlKey || event.metaKey || event.shiftKey) return props.onSelect(event);
			if (props.entry.kind === "directory") return void workspace.open(props.entry.path);
			void controller.previewWorkspaceFile(props.entry.path, event.currentTarget as HTMLElement);
		};
		const actions = (): MenuAction[] => {
			const { path, kind } = props.entry;
			const openFolder: MenuAction = { id: "open-folder", icon: "folder", label: t("workspace.openFolder"), run: () => void workspace.open(parentOf(path)) };
			return [
				{ id: "mention", icon: "mention", label: t("workspace.mention"), run: () => controller.mention([{ path, kind }]) },
				...(parentOf(path) !== workspace.folder.value ? [openFolder] : []),
				{ id: "download", icon: "download", label: t("workspace.download"), run: () => void workspace.download([path]).catch(toastError) },
				{ id: "rename", icon: "compose", label: t("rename"), run: () => props.onRename(true) },
				{ id: "transfer", icon: "transfer", label: t("workspace.transfer"), run: () => { workspace.carried.value = [path]; } },
				{ id: "remove", icon: "trash", label: t("delete"), danger: true, run: () => void workspace.remove([path]).catch(toastError) },
			];
		};
		const openMenu = () => {
			const anchor = more.value!;
			if (overlays.current.value?.anchor === anchor) return overlays.close();
			overlays.open({ id: "entry-actions", kind: "popover", anchor, align: "end", component: ActionMenu, props: { controller, label: `${t("more")}: ${name.value}`, actions: actions() } });
		};
		return () => {
			const { path, kind, size, mtimeMs } = props.entry;
			const sort = workspace.sort.value;
			const detail = props.showFolder ? parentOf(path).slice(WORKSPACE.length + 1)
				: sort === "time" ? shortDate(mtimeMs) : sort === "size" && kind === "file" ? formatBytes(size) : "";
			return (
				<div class="entry" role="listitem" data-path={path} data-kind={kind} data-selected={props.selected || undefined}
					onContextmenu={(event) => { event.preventDefault(); openMenu(); }}>
					<label class="entry-mark">
						<input type="checkbox" checked={props.selected} aria-label={t("workspace.select", name.value)} onClick={(event) => {
							const box = event.currentTarget as HTMLInputElement;
							props.onSelect(event);
							// Vue leaves a box alone whose row stays selected, but the click has unchecked it.
							void nextTick(() => { box.checked = props.selected; });
						}} />
						<Icon name={kind === "directory" ? "folder" : "file"} size={18} />
					</label>
					{props.renaming ? (
						<NameForm name={name.value} label={`${t("rename")}: ${name.value}`} maxlength={255} selected={stemLength(props.entry)}
							save={async (next) => { await workspace.rename(path, next); await workspace.refresh(); }} onClose={() => props.onRename(false)} />
					) : <>
						<button class="entry-main" type="button" title={path.slice(WORKSPACE.length + 1)} onClick={open}>
							<span class="entry-name">{name.value}</span>
							{detail && <span class="entry-detail">{detail}</span>}
						</button>
						<button class="icon-btn small entry-more" type="button" data-action="more" title={t("more")} aria-label={`${t("more")}: ${name.value}`} aria-haspopup="menu"
							ref={more} onClick={openMenu}><Icon name="more" size={16} /></button>
					</>}
				</div>
			);
		};
	},
});

const UsageBar = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		return () => {
			const usage = controller.workspace.usage.value;
			if (!usage) return null;
			const part = usage.used / usage.limit;
			const label = t("workspace.usage", formatBytes(usage.used), formatBytes(usage.limit));
			return (
				<footer class="workspace-foot">
					{usage.unimported > 0 && <div class="composer-notice" role="status"><Icon name="alert" size={15} /><span>{t("workspace.unimported", usage.unimported)}</span></div>}
					<div class="usage">
						{part >= NEARLY_FULL && <>
							<div class="bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}><span style={{ width: `${Math.min(part, 1) * 100}%` }} /></div>
							<span>{label}</span>
						</>}
						<button class="btn small ghost" id="trash-toggle" type="button" aria-haspopup="dialog" onClick={(event) => controller.openTrash(event.currentTarget as HTMLElement)}>
							<Icon name="trash" size={14} />{t("workspace.trash")}</button>
					</div>
				</footer>
			);
		};
	},
});

export const WorkspaceView = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const { workspace, overlays } = controller;
		const files = shallowRef<HTMLInputElement>();
		const folders = shallowRef<HTMLInputElement>();
		const list = shallowRef<HTMLElement>();
		const search = shallowRef<HTMLInputElement>();
		const searchOpen = shallowRef(false);
		const folderButton = shallowRef<HTMLButtonElement>();
		const dragging = shallowRef(false);
		const renaming = shallowRef<string>();
		const shown = shallowRef(PAGE);
		const entries = computed(() => workspace.entries.value ?? []);
		const rows = computed(() => {
			const wanted = entries.value.findIndex(({ path }) => path === (renaming.value ?? workspace.revealed.value));
			return entries.value.slice(0, Math.max(shown.value, wanted + 1));
		});
		let anchor: string | undefined;

		watch([() => controller.view.value === "workspace", () => workspace.usage.value?.revision, workspace.query], ([visible]) => {
			if (visible && workspace.usage.value) void workspace.refresh();
		}, { immediate: true });
		watch(workspace.folder, () => { searchOpen.value = false; });
		watch([workspace.folder, workspace.query], () => {
			shown.value = PAGE;
			renaming.value = undefined;
			anchor = undefined;
			if (list.value) list.value.scrollTop = 0;
		});
		watch(entries, async (_next, previous) => {
			const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("#entries .entry");
			if (!row) return;
			const index = previous.findIndex((entry) => entry.path === row.dataset.path);
			await nextTick();
			if (document.activeElement !== document.body) return;
			const items = list.value?.querySelectorAll<HTMLElement>(".entry-main");
			(items?.[Math.min(Math.max(index, 0), items.length - 1)] ?? search.value)?.focus({ preventScroll: true });
		}, { flush: "pre" });

		const upload = async (picked: readonly LocalFile[] | Promise<readonly LocalFile[]>) => {
			const folder = workspace.folder.value;
			workspace.query.value = "";
			try {
				await workspace.uploads.upload(await picked, folder);
			} catch (error) {
				toastError(error);
			}
		};
		const openUploads = (event: MouseEvent) => overlays.open({
			id: "upload", kind: "popover", anchor: event.currentTarget as HTMLElement, align: "end", component: ActionMenu,
			props: { controller, label: t("workspace.upload"), actions: [
				{ id: "files", icon: "file", label: t("workspace.uploadFiles"), run: () => files.value!.click() },
				{ id: "folder", icon: "folder", label: t("workspace.uploadFolder"), run: () => folders.value!.click() },
			] satisfies MenuAction[] },
		});
		const openSort = (event: MouseEvent) => overlays.open({
			id: "sort", kind: "popover", anchor: event.currentTarget as HTMLElement, align: "end", component: ActionMenu,
			props: { controller, label: t("workspace.sort"), focus: workspace.sort.value, actions: SORT_KEYS.map((key): MenuAction => ({
				id: key, icon: "sort", label: t(`workspace.sort.${key}`), checked: workspace.sort.value === key, run: () => { workspace.sort.value = key; },
			})) },
		});
		const createFolder = async () => {
			try {
				const path = await workspace.createFolder();
				await workspace.refresh();
				renaming.value = path;
			} catch (error) {
				toastError(error);
			}
		};
		const select = (path: string, event: MouseEvent) => {
			const paths = entries.value.map((entry) => entry.path);
			const [from, to] = [paths.indexOf(anchor ?? path), paths.indexOf(path)];
			if (event.shiftKey && from >= 0) workspace.select([...workspace.selected.value, ...paths.slice(Math.min(from, to), Math.max(from, to) + 1)]);
			else workspace.toggle(path);
			anchor = path;
		};
		const upToParent = (event: KeyboardEvent) => {
			if (event.key !== "ArrowUp" || !event.altKey || event.defaultPrevented || event.isComposing || overlays.current.value || overlays.confirmation.value) return;
			if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
			if (workspace.folder.value === WORKSPACE) return;
			event.preventDefault();
			void workspace.open(parentOf(workspace.folder.value));
		};
		const keydown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.target instanceof HTMLInputElement && event.target.type !== "checkbox") return;
			const items = [...list.value!.querySelectorAll<HTMLElement>(".entry")];
			const current = items.indexOf((event.target as HTMLElement).closest<HTMLElement>(".entry")!);
			const path = items[current]?.dataset.path;
			const next = event.altKey ? -1 : event.key === "ArrowDown" ? current + 1 : event.key === "ArrowUp" ? current - 1 : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
			if (items[next]) items[next].querySelector<HTMLElement>(".entry-main")?.focus();
			else if (event.key === "F2" && path) renaming.value = path;
			else if (event.key === "Delete" && path) {
				void workspace.remove(workspace.selected.value.has(path) ? [...workspace.selected.value] : [path]).catch(toastError);
			} else if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) workspace.select(entries.value.map((entry) => entry.path));
			else if (event.key === "Escape" && workspace.selected.value.size) workspace.select([]);
			else return;
			event.preventDefault();
		};

		const openSearch = async () => {
			overlays.closeIf("workspace-path", false);
			searchOpen.value = true;
			await nextTick();
			search.value?.focus();
		};
		const closeSearch = async () => {
			searchOpen.value = false;
			if (workspace.query.value) workspace.query.value = "";
			await nextTick();
			folderButton.value?.focus({ preventScroll: true });
		};
		const searchKeydown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
			if (workspace.query.value) {
				event.preventDefault();
				event.stopPropagation();
				workspace.query.value = "";
			} else if (workspace.folder.value !== WORKSPACE) {
				event.preventDefault();
				event.stopPropagation();
				void closeSearch();
			}
		};
		const searchBox = (label: string) => (
			<div class="chat-search"><Icon name="search" size={14} />
				<input type="search" id="workspace-search" placeholder={label} aria-label={label} autocomplete="off" spellcheck="false"
					value={workspace.query.value} ref={search} onInput={(event) => { workspace.query.value = (event.target as HTMLInputElement).value; }} onKeydown={searchKeydown} />
				{workspace.query.value && <button type="button" class="icon-btn small" title={t("chat.clearSearch")} aria-label={t("chat.clearSearch")}
					onClick={() => { workspace.query.value = ""; search.value?.focus(); }}><Icon name="x" size={14} /></button>}
			</div>
		);
		const folderTools = (hideCreate: boolean) => (
			<>
				<button class="icon-btn" id="workspace-sort" type="button" hidden={hideCreate} title={t("workspace.sort")} aria-label={t("workspace.sort")} aria-haspopup="menu" onClick={openSort}><Icon name="sort" size={17} /></button>
				<button class="icon-btn" id="new-folder" type="button" hidden={hideCreate} title={t("workspace.newFolder")} aria-label={t("workspace.newFolder")} onClick={() => void createFolder()}><Icon name="folderPlus" size={18} /></button>
				<button class="btn small" id="upload" type="button" aria-label={t("workspace.upload")} aria-haspopup="menu" onClick={openUploads}><Icon name="upload" size={14} /><span class="upload-label">{t("workspace.upload")}</span></button>
			</>
		);
		const openPathMenu = (event: MouseEvent) => {
			const anchor = event.currentTarget as HTMLElement;
			if (overlays.current.value?.anchor === anchor) return overlays.close();
			const folder = workspace.folder.value;
			const names = folder.slice(WORKSPACE.length + 1).split("/");
			const paths = [WORKSPACE, ...names.map((_, index) => `${WORKSPACE}/${names.slice(0, index + 1).join("/")}`)];
			overlays.open({
				id: "workspace-path", kind: "popover", anchor, component: ActionMenu,
				props: {
					controller, label: t("workspace.folderPath"), focus: `folder-${paths.length - 1}`,
					actions: paths.map((path, index): MenuAction => ({
						id: `folder-${index}`, icon: "folder", label: index === 0 ? t("view.workspace") : nameOf(path), title: path,
						indent: index, checked: path === folder,
						run: () => { if (path !== workspace.folder.value) void workspace.open(path); },
					})),
				},
			});
		};

		const toolbar = () => {
			const selected = [...workspace.selected.value];
			if (!selected.length) {
				const current = workspace.folder.value;
				const inFolder = current !== WORKSPACE;
				const searching = workspace.query.value.trim() !== "";
				if (!inFolder) return <>{searchBox(t("workspace.search"))}{folderTools(searching)}</>;
				if (searchOpen.value || searching) return (
					<>
						{searchBox(t("workspace.searchAll"))}
						<button class="btn small ghost" id="workspace-search-cancel" type="button" onClick={() => void closeSearch()}>{t("cancel")}</button>
					</>
				);
				const parent = parentOf(current);
				const upLabel = t("workspace.upTo", parent === WORKSPACE ? t("view.workspace") : nameOf(parent));
				return (
					<>
						<div class="location-bar">
							<button class="icon-btn" id="workspace-up" type="button" title={upLabel} aria-label={upLabel} onClick={() => void workspace.open(parent)}><Icon name="back" size={17} /></button>
							<button class="folder-current" id="workspace-path" type="button" title={current} aria-label={`${t("workspace.folderPath")}: ${nameOf(current)}`} aria-haspopup="menu" ref={folderButton} onClick={openPathMenu}>
								<span class="folder-name">{nameOf(current)}</span><Icon name="chevron" size={12} />
							</button>
						</div>
						<button class="icon-btn" id="workspace-search-toggle" type="button" title={t("workspace.searchAll")} aria-label={t("workspace.searchAll")} onClick={() => void openSearch()}><Icon name="search" size={17} /></button>
						{folderTools(false)}
					</>
				);
			}
			const act = (id: string, icon: Parameters<typeof Icon>[0]["name"], label: string, run: () => unknown) => (
				<button class="icon-btn" type="button" data-action={id} title={label} aria-label={label} onClick={() => run()}><Icon name={icon} size={17} /></button>
			);
			return (
				<div class="selection" role="toolbar">
					{act("deselect", "x", t("cancel"), () => workspace.select([]))}
					<span class="selection-count" role="status">{t("workspace.selected", selected.length)}</span>
					{act("mention", "mention", t("workspace.mention"), () => controller.mention(entries.value.filter((entry) => workspace.selected.value.has(entry.path))))}
					{act("download", "download", t("workspace.download"), () => workspace.download(selected).catch(toastError))}
					{act("transfer", "transfer", t("workspace.transfer"), () => {
						workspace.carried.value = selected;
						workspace.select([]);
					})}
					{act("remove", "trash", t("delete"), () => workspace.remove(selected).catch(toastError))}
				</div>
			);
		};

		return () => {
			const carried = workspace.carried.value;
			const searching = workspace.query.value.trim() !== "";
			return (
				<div class="workspace" data-dragging={dragging.value || undefined} data-drop-label={t("workspace.drop")} onKeydown={upToParent}
					onDragover={(event) => {
						if (!event.dataTransfer?.types.includes("Files")) return;
						event.preventDefault();
						event.dataTransfer.dropEffect = "copy";
						dragging.value = true;
					}}
					onDragleave={(event) => {
						if (!(event.relatedTarget instanceof Node) || !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) dragging.value = false;
					}}
					onDrop={(event) => {
						if (!event.dataTransfer?.types.includes("Files")) return;
						event.preventDefault();
						dragging.value = false;
						void upload(droppedFiles(event.dataTransfer));
					}}>
					<div class="viewbar">{toolbar()}</div>
					<input hidden type="file" multiple id="upload-files" ref={files} onChange={() => void upload(pickedFiles(files.value!))} />
					<input hidden type="file" {...{ webkitdirectory: true }} id="upload-folder" ref={folders} onChange={() => void upload(pickedFiles(folders.value!))} />
					<UploadStrip controller={controller} />
					<div class="entry-list" id="entries" role="list" ref={list} data-selecting={workspace.selected.value.size > 0 || undefined} onKeydown={keydown}>
						{workspace.error.value ? <div class="list-empty" role="alert">{workspace.error.value}</div>
							: workspace.entries.value?.length === 0 && <div class="list-empty" role="status">{t(searching ? "workspace.noMatch" : "workspace.empty")}</div>}
						{rows.value.map((entry) => (
							<EntryRow controller={controller} entry={entry} key={entry.path} selected={workspace.selected.value.has(entry.path)} showFolder={searching}
								renaming={renaming.value === entry.path} onSelect={(event) => select(entry.path, event)}
								onRename={(active) => {
									renaming.value = active ? entry.path : undefined;
									if (!active) void nextTick(() => list.value?.querySelector<HTMLElement>(`[data-path="${CSS.escape(entry.path)}"] .entry-main`)?.focus());
								}} />
						))}
						{entries.value.length > rows.value.length && <button class="btn small" type="button" onClick={() => { shown.value = rows.value.length + PAGE; }}>{t("tool.more", entries.value.length - rows.value.length)}</button>}
					</div>
					{carried.length > 0 && <div class="carry" role="toolbar" aria-label={t("workspace.transfer")}>
						<span>{carried.length === 1 ? nameOf(carried[0]!) : t("tool.items", carried.length)}</span>
						<button class="btn small ghost" type="button" data-action="cancel" onClick={() => { workspace.carried.value = []; }}>{t("cancel")}</button>
						<button class="btn small" type="button" data-action="copy" disabled={searching} onClick={() => void workspace.put("copy").catch(toastError)}>{t("workspace.copyHere")}</button>
						<button class="btn small primary" type="button" data-action="move" disabled={searching} onClick={() => void workspace.put("move").catch(toastError)}>{t("workspace.moveHere")}</button>
					</div>}
					<UsageBar controller={controller} />
				</div>
			);
		};
	},
});
