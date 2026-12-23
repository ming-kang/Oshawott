import { computed, nextTick, shallowRef } from "vue";
import type { OpenedFile, WorkspaceEntry, WorkspaceUsage } from "../../contracts/workspace.ts";
import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import { ContentStore } from "../../lib/content-store.ts";
import { nameOf, parentOf, prefixOf, WORKSPACE } from "../../lib/workspace-path.ts";
import { zipOf, ZipTooLarge } from "../../lib/zip.ts";
import { t } from "../i18n/index.ts";
import type { Overlays } from "../overlay.ts";
import type { EngineRefs } from "../session.ts";
import { download, errorMessage, toast, toastError } from "../ui.ts";
import { watchMember } from "../watch-member.ts";
import { Uploads } from "./uploads.ts";

const context = BACKGROUND_CONTEXT;
const MAX_FOUND = 200;

export type SortKey = "name" | "time" | "size";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: WorkspaceEntry, b: WorkspaceEntry) => collator.compare(nameOf(a.path), nameOf(b.path));
const ORDERS: Record<SortKey, (a: WorkspaceEntry, b: WorkspaceEntry) => number> = {
	name: byName,
	time: (a, b) => b.mtimeMs - a.mtimeMs || byName(a, b),
	size: (a, b) => b.size - a.size || byName(a, b),
};
const foldersFirst = (a: WorkspaceEntry, b: WorkspaceEntry) => Number(b.kind === "directory") - Number(a.kind === "directory");

export class WorkspaceState {
	readonly usage = shallowRef<WorkspaceUsage>();
	readonly folder = shallowRef(WORKSPACE);
	readonly query = shallowRef("");
	readonly sort = shallowRef<SortKey>("name");
	readonly #found = shallowRef<readonly WorkspaceEntry[]>();
	readonly #searched = shallowRef(false);
	readonly error = shallowRef("");
	readonly selected = shallowRef<ReadonlySet<string>>(new Set());
	/** Listed even beyond the first rows. */
	readonly revealed = shallowRef<string>();
	/** What waits for the user to open the folder to move or copy it to. */
	readonly carried = shallowRef<readonly string[]>([]);
	readonly entries = computed(() => this.#searched.value ? this.#found.value
		: this.#found.value && [...this.#found.value].sort((a, b) => foldersFirst(a, b) || ORDERS[this.sort.value](a, b)));
	readonly uploads: Uploads;
	readonly #overlays: Overlays;
	readonly #engine: () => EngineRefs["workspace"];
	#content: Promise<ContentStore> | undefined;
	#loading: Promise<void> | undefined;
	#stale = false;

	constructor(engine: () => EngineRefs["workspace"], overlays: Overlays) {
		this.#engine = engine;
		this.#overlays = overlays;
		this.uploads = new Uploads({ engine, content: () => this.#store(), ask: (existing) => this.#askOnClash(existing) });
	}

	async attach(workspace: EngineRefs["workspace"]) {
		watchMember(await workspace.usage.watch(context), (usage) => { this.usage.value = usage; });
	}

	#store() {
		return this.#content ??= ContentStore.open().catch((error) => {
			this.#content = undefined;
			throw error;
		});
	}

	async blob(file: OpenedFile): Promise<Blob> {
		return (await this.#store()).blobOf(file.parts);
	}

	#askOnClash(existing: readonly string[]) {
		return new Promise<"replace" | "keep" | undefined>((resolve) => {
			void this.#overlays.request({
				subject: existing.length === 1 ? t("workspace.clash", nameOf(existing[0]!)) : t("workspace.clashCount", existing.length),
				action: t("workspace.replace"), onSuccess: () => resolve("replace"),
				alternative: { action: t("workspace.keepBoth"), choose: () => resolve("keep") },
				onCancel: () => resolve(undefined),
			});
		});
	}

	refresh(): Promise<void> {
		this.#stale = true;
		return this.#loading ??= this.#load().finally(() => { this.#loading = undefined; });
	}

	async #load() {
		while (this.#stale) {
			this.#stale = false;
			const folder = this.folder.value;
			const query = this.query.value.trim();
			try {
				const found = query ? await this.#engine().search({ query, limit: MAX_FOUND }, context) : await this.#engine().list({ path: folder }, context);
				if (folder !== this.folder.value || query !== this.query.value.trim()) {
					this.#stale = true;
					continue;
				}
				if (!found) {
					this.folder.value = parentOf(folder);
					this.#stale = true;
					continue;
				}
				const paths = new Set(found.map(({ path }) => path));
				if ([...this.selected.value].some((path) => !paths.has(path))) this.selected.value = new Set([...this.selected.value].filter((path) => paths.has(path)));
				this.#found.value = found;
				this.#searched.value = query !== "";
				this.error.value = "";
			} catch (error) {
				this.error.value = errorMessage(error);
			}
		}
	}

	open(folder: string) {
		this.folder.value = folder;
		this.query.value = "";
		this.selected.value = new Set();
		this.revealed.value = undefined;
		return this.refresh();
	}

	async reveal(path: string) {
		await this.open(parentOf(path));
		this.selected.value = new Set([path]);
		this.revealed.value = path;
		await nextTick();
	}

	select(paths: Iterable<string>) {
		this.selected.value = new Set(paths);
	}

	toggle(path: string) {
		const next = new Set(this.selected.value);
		if (!next.delete(path)) next.add(path);
		this.selected.value = next;
	}

	createFolder() {
		return this.#engine().createFolder({ path: prefixOf(this.folder.value) + t("workspace.newFolder") }, context);
	}

	rename(path: string, name: string) {
		return this.#engine().rename({ path, name }, context);
	}

	async put(how: "move" | "copy") {
		const { folder, carried } = this;
		const to = folder.value;
		const paths = await this.#engine()[how]({ paths: [...carried.value], to }, context);
		carried.value = [];
		await this.refresh();
		if (folder.value === to && !this.query.value.trim()) this.select(paths);
	}

	async remove(paths: readonly string[]) {
		const ids = await this.#engine().remove({ paths: [...paths] }, context);
		if (!ids.length) return;
		this.carried.value = this.carried.value.filter((path) => !paths.includes(path));
		toast(paths.length === 1 ? t("workspace.deleted", nameOf(paths[0]!)) : t("workspace.deletedCount", paths.length), "info", {
			label: t("undo"), run: () => void this.#engine().restore({ ids }, context).catch(toastError),
		});
	}

	async download(paths: readonly string[]) {
		const files = await this.#engine().files({ paths: [...paths] }, context);
		const [only] = files;
		if (paths.length === 1 && only && only.path === paths[0]) return download(await this.blob(only), nameOf(only.path));
		const parents = new Set(paths.map(parentOf));
		const base = prefixOf(parents.size === 1 ? [...parents][0]! : WORKSPACE).length;
		const name = paths.length === 1 ? nameOf(paths[0]!) : parents.size === 1 && !parents.has(WORKSPACE) ? nameOf([...parents][0]!) : t("view.workspace");
		try {
			const contents = await Promise.all(files.map(async (file) => ({ name: file.path.slice(base), mtimeMs: file.mtimeMs, blob: await this.blob(file) })));
			download(await zipOf(contents), `${name}.zip`);
		} catch (error) {
			throw error instanceof ZipTooLarge ? new Error(t("workspace.zipTooLarge")) : error;
		}
	}
}
