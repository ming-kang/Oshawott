import { shallowRef } from "vue";
import type { ContentStore } from "../../lib/content-store.ts";
import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import { nameOf } from "../../lib/workspace-path.ts";
import { t } from "../i18n/index.ts";
import type { EngineRefs } from "../session.ts";
import { errorMessage } from "../ui.ts";

const context = BACKGROUND_CONTEXT;
const PARALLEL = 4;
const PATHS_PER_CALL = 5_000;

/** `path` is relative to the folder it is uploaded to. */
export type LocalFile = { readonly file: File; readonly path: string };
export type OnClash = "replace" | "keep";
type Progress = { readonly name: string; readonly done: number; readonly count: number; readonly part: number };
type Failure = { readonly name: string; readonly message: string };

export interface UploadHost {
	engine(): EngineRefs["workspace"];
	content(): Promise<ContentStore>;
	/** Undefined cancels the upload. */
	ask(existing: readonly string[]): Promise<OnClash | undefined>;
}

const safeName = (name: string) => name.normalize("NFC").replace(/[\\:\u0000-\u001f\u007f]/g, "-").slice(-255);
const safePath = (path: string) => path.split("/").filter((name) => name.trim()).map(safeName).join("/") || "file";
const isFull = (error: unknown) => (error as Error | undefined)?.name === "QuotaExceededError";

export class Uploads {
	readonly progress = shallowRef<Progress>();
	readonly failures = shallowRef<readonly Failure[]>([]);
	readonly #host: UploadHost;
	#last: Promise<unknown> = Promise.resolve();
	#running: AbortController | undefined;
	#unfinished = 0;

	constructor(host: UploadHost) {
		this.#host = host;
	}

	/** Returns where the files are now, without those that failed. */
	upload(files: readonly LocalFile[], folder: string, onClash?: OnClash): Promise<string[]> {
		if (!this.#unfinished++) this.failures.value = [];
		const run = this.#last.then(() => this.#upload(files, folder, onClash)).finally(() => { this.#unfinished--; });
		this.#last = run.catch(() => undefined);
		return run;
	}

	cancel() {
		this.#running?.abort();
	}

	async #upload(files: readonly LocalFile[], folder: string, given: OnClash | undefined): Promise<string[]> {
		if (!files.length) return [];
		const targets = files.map(({ file, path }) => ({ file, path: `${folder}/${safePath(path)}` }));
		const size = targets.reduce((sum, { file }) => sum + file.size, 0);
		const { limit, used, trash } = this.#host.engine().usage.value;
		if (size > limit - used + trash) throw new Error(t("problem.quota"));
		const onClash = given ?? await this.#settle(targets.map(({ path }) => path));
		if (!onClash) return [];

		const store = await this.#host.content();
		const running = new AbortController();
		this.#running = running;
		const added: string[] = [];
		const failures: Failure[] = [];
		let done = 0;
		let written = 0;
		const report = (path: string) => {
			this.progress.value = { name: nameOf(path), done, count: targets.length, part: size ? written / size : done / targets.length };
		};
		const queue = targets.entries();
		const work = async () => {
			for (const [index, { file, path }] of queue) {
				if (running.signal.aborted) return;
				let counted = 0;
				const count = (bytes: number) => {
					written += bytes - counted;
					counted = bytes;
					report(path);
				};
				count(0);
				try {
					const parts = file.size ? [await store.write(file, { signal: running.signal, onProgress: count })] : [];
					added[index] = await this.#host.engine().add({ path, parts, replace: onClash === "replace" }, context);
				} catch (error) {
					if (running.signal.aborted) return;
					failures.push({ name: nameOf(path), message: isFull(error) ? t("problem.quota") : errorMessage(error) });
					if (isFull(error)) running.abort();
				}
				done++;
				count(file.size);
			}
		};
		try {
			await Promise.all(Array.from({ length: Math.min(PARALLEL, targets.length) }, work));
		} finally {
			this.#running = undefined;
			this.progress.value = undefined;
			this.failures.value = [...this.failures.value, ...failures];
		}
		return added.filter((path) => path !== undefined);
	}

	async #settle(paths: readonly string[]): Promise<OnClash | undefined> {
		const existing: string[] = [];
		for (let at = 0; at < paths.length; at += PATHS_PER_CALL) {
			existing.push(...await this.#host.engine().taken({ paths: paths.slice(at, at + PATHS_PER_CALL) }, context));
		}
		return existing.length ? this.#host.ask(existing) : "keep";
	}
}

async function filesIn(entry: FileSystemEntry, folder: string): Promise<LocalFile[]> {
	const path = folder + entry.name;
	if (entry.isFile) return [{ path, file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) }];
	const reader = (entry as FileSystemDirectoryEntry).createReader();
	const files: LocalFile[] = [];
	for (;;) {
		// Chromium returns at most 100 entries per call.
		const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
		if (!batch.length) return files;
		for (const child of batch) files.push(...await filesIn(child, `${path}/`));
	}
}

export async function droppedFiles(transfer: DataTransfer): Promise<LocalFile[]> {
	// The browser empties the transfer as soon as the drop event has been handled.
	const dropped = [...transfer.items].filter((item) => item.kind === "file").map((item) => item.webkitGetAsEntry() ?? item.getAsFile());
	const found = await Promise.all(dropped.map((item) => item === null ? [] : item instanceof File ? [{ file: item, path: item.name }] : filesIn(item, "")));
	return found.flat();
}

export const pickedFiles = (input: HTMLInputElement): LocalFile[] => {
	const files = [...input.files ?? []].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
	input.value = "";
	return files;
};
