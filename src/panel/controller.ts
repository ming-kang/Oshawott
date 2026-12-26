import { nextTick, shallowRef } from "vue";
import type { EntryId } from "@earendil-works/pi-durable";
import { type AttachmentInput, Chats, type ChatSummary } from "../contracts/chat.ts";
import { type ChatConfiguration, Providers } from "../contracts/providers.ts";
import { Settings } from "../contracts/settings.ts";
import { type OpenedFile, Workspace, type WorkspaceEntry } from "../contracts/workspace.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { cleanFileName, shownName } from "../lib/attachments.ts";
import { hostOf } from "../lib/urls.ts";
import { isWithin, nameOf, WORKSPACE } from "../lib/workspace-path.ts";
import { updatedAt } from "./chat-groups.ts";
import { ChatMenu } from "./chats.tsx";
import { ComposerState } from "./composer-state.ts";
import { engineConnector, type PanelHost } from "./connection.ts";
import { DraftSession } from "./draft-session.ts";
import { mentionOf } from "./mentions.ts";
import { ModelMenu, StopConfirmMenu, ThinkingMenu } from "./menus.tsx";
import { supportsVision } from "./models.ts";
import { Overlays } from "./overlay.ts";
import { ProviderEditorSheet } from "./provider-editor.tsx";
import { ChatSession } from "./session.ts";
import { SettingsSheet } from "./settings.tsx";
import { receiveMail } from "../platform/panel-mail.ts";
import { SiteAccess } from "./site-access.ts";
import { PanelStore } from "./store.ts";
import { TabTracker } from "./tab.ts";
import { ThreadScroll } from "./thread-scroll.ts";
import { t } from "./i18n/index.ts";
import { download, toast, toastError } from "./ui.ts";
import { FileSheet } from "./workspace/preview.tsx";
import { WorkspaceState } from "./workspace/state.ts";
import { TrashSheet } from "./workspace/trash.tsx";
import type { LocalFile } from "./workspace/uploads.ts";

const context = BACKGROUND_CONTEXT;
export type PanelView = "chat" | "workspace";
/** A longer selection becomes an attachment, which the composer shows on one line. */
const INLINE_QUOTE_CHARS = 2_000;
type Origin = { id: number | undefined; revision: number; load: number };

export class PanelController {
	readonly host: PanelHost;
	readonly session: ChatSession;
	readonly store: PanelStore;
	readonly composer: ComposerState;
	readonly drafts: DraftSession;
	readonly overlays = new Overlays();
	readonly workspace = new WorkspaceState(() => this.engine.workspace, this.overlays);
	readonly view = shallowRef<PanelView>("chat");
	readonly tabs = new TabTracker();
	readonly scroll = new ThreadScroll();
	readonly chatsButton = shallowRef<HTMLButtonElement>();
	readonly settingsButton = shallowRef<HTMLButtonElement>();
	readonly #siteAccess = new SiteAccess();
	#viewFrame: number | undefined;

	constructor(host: PanelHost) {
		this.host = host;
		this.session = new ChatSession(host, () => this.#scheduleView());
		this.store = new PanelStore(this.session);
		this.composer = new ComposerState(() => this.drafts.schedule(), (files, stillHere) =>
			this.#keepAndMention(files.map((file) => ({ file, path: file.name })), stillHere));
		this.drafts = new DraftSession(this.composer, () => this.session.id);
	}

	get engine() {
		const { engine } = this.session;
		if (!engine) throw new Error(t("reconnecting"));
		return engine;
	}

	#scheduleView() {
		this.#viewFrame ??= requestAnimationFrame(() => {
			this.#viewFrame = undefined;
			this.store.publishView();
		});
	}

	async start() {
		await this.#siteAccess.watch();
		this.tabs.start();
		await engineConnector(this.host, (reconnecting) => { this.store.reconnecting.value = reconnecting; })();
		await this.host.load([], context);
		const [chats, settings, providers, workspace] = await Promise.all([
			this.host.get(Chats, {}, context), this.host.get(Settings, {}, context), this.host.get(Providers, {}, context), this.host.get(Workspace, {}, context),
		]);
		const engine = { chats, settings, providers, workspace };
		this.session.attach(engine);
		await this.workspace.attach(workspace);
		const versionIds = (chats: readonly ChatSummary[]) => chats.flatMap((chat) => chat.versions.map((version) => version.id));
		await this.store.attach(engine, async (previous, next) => {
			const current = new Set(versionIds(next));
			const removed = versionIds(previous).filter((id) => !current.has(id));
			for (const id of removed) await this.drafts.forget(id);
			if (removed.some((id) => id === this.session.id)) await this.#open(undefined, { discardPrevious: true });
		});
		await this.drafts.opened();
		this.session.markLoaded();
		const newest = [...this.store.chats.value].sort((a, b) => updatedAt(b) - updatedAt(a))[0];
		await this.#open(newest?.current);
		await receiveMail((mail) => {
			if ("quote" in mail) return this.#quote(mail.quote);
			const { open } = mail;
			if (this.store.chats.value.some((chat) => chat.versions.some((version) => version.id === open))) void this.selectVersion(open);
		}).catch(toastError);
		if (!this.overlays.current.value) this.composer.focus();
		return engine;
	}

	async #open(id: number | undefined, options: { preserveComposer?: boolean; discardPrevious?: boolean } = {}) {
		if (id === this.session.id && this.session.loaded && (id === undefined ? this.drafts.ready : this.session.chat)) return;
		await this.session.open(id, (commit) => this.drafts.switchTo(id, options, () => {
			this.overlays.closeIf("file");
			commit();
			this.store.beginConversation(id);
			this.store.publishView();
		}));
		this.store.publishView();
	}

	async #createChat(configuration: ChatConfiguration, raw: string, files: AttachmentInput[], origin: Origin) {
		const created = await this.engine.chats.createChat({ configuration }, context);
		if (this.session.id === undefined && this.drafts.generation === origin.load) {
			await this.#open(created, { preserveComposer: true });
			origin.load = this.drafts.generation;
		} else await this.drafts.adopt(created, { text: raw, attachments: files, updatedAt: Date.now() });
		return created;
	}

	async #settle(id: number, origin: Origin, given: string | undefined, raw: string, files: AttachmentInput[]) {
		const visible = this.session.id === id && this.drafts.generation === origin.load;
		if (visible && given === undefined && this.composer.revision === origin.revision && this.composer.text === raw) this.composer.clearText();
		if (visible) this.composer.attachments.removeSubmitted(files.map((item) => item.id));
		await this.drafts.submitted(id, raw, files, visible);
		if (visible) this.scroll.toBottom();
	}

	async send(given?: string) {
		const raw = given ?? this.composer.text;
		const text = raw.trim();
		const files = this.composer.pending();
		if ((!text && !files.length) || this.store.sending.value || !this.session.engine) return;
		if (this.store.needsSetup.value) return this.openProviderEditor();
		if (!this.store.ready.value) return;
		const load = this.drafts.generation;
		this.#siteAccess.request();
		if (this.session.configuring) {
			await this.session.configuring;
			this.store.publishView();
		}
		const configuration = this.store.configuration.value;
		if (!configuration || !this.store.ready.value || this.store.sending.value || load !== this.drafts.generation) return;
		const delivery = this.store.busyMode.value;
		this.store.sending.value = true;
		const origin: Origin = { id: this.session.id, revision: this.composer.revision, load: this.drafts.generation };
		try {
			if (files.some((item) => item.mimeType.startsWith("image/")) && !supportsVision(this.store.providers.value, configuration.model)) return;
			const id = origin.id ?? await this.#createChat(configuration, raw, files, origin);
			await this.session.with(id, (target) => target.send({
				text, requestId: crypto.randomUUID(), whenBusy: delivery, attachments: files,
				...this.#targetTab(),
			}, context));
			await this.#settle(id, origin, given, raw, files);
		} catch (error) {
			toastError(error);
		} finally {
			this.store.sending.value = false;
			this.composer.resize();
		}
	}

	#targetTab() {
		const tab = this.tabs.current.value;
		return tab?.available ? { tabId: tab.id } : {};
	}

	async retry() {
		if (!this.store.ready.value || this.session.configuring) return;
		await this.session.chat?.continueQueued(context);
	}

	async fork(entry: EntryId, text?: string, submitted?: () => boolean): Promise<number | undefined> {
		const version = this.session.id;
		if (version === undefined || this.store.forking.value || !this.store.ready.value || this.session.configuring) return undefined;
		const load = this.drafts.generation;
		if (this.overlays.hasEdits(submitted) && !await this.overlays.confirmDiscard()) return undefined;
		if (load !== this.drafts.generation || this.store.forking.value || !this.store.ready.value) return undefined;
		this.store.forking.value = true;
		try {
			const id = await this.engine.chats.forkChat({
				version, entry, requestId: crypto.randomUUID(), ...(text === undefined ? {} : { text }), ...this.#targetTab(),
			}, context);
			if (load === this.drafts.generation) void this.#open(id).catch(toastError);
			return id;
		} catch (error) {
			toastError(error);
			return undefined;
		} finally {
			this.store.forking.value = false;
		}
	}

	#quote({ text, url }: { text: string; url: string }) {
		this.overlays.close(false);
		this.showView("chat");
		if (text.length <= INLINE_QUOTE_CHARS) return void nextTick(() => this.composer.quote(text, url));
		const name = `${cleanFileName(hostOf(url) || "selection")}.txt`;
		void this.composer.attachments.addFiles([new File([`${url}\n\n${text}`], name, { type: "text/plain" })]).catch(toastError);
	}

	openChats() {
		if (this.overlays.current.value?.id === "chats") return this.overlays.close();
		const anchor = this.chatsButton.value;
		if (!anchor) return;
		this.overlays.open({ id: "chats", kind: "popover", anchor, component: ChatMenu, props: { controller: this } });
	}

	selectVersion(id: number) {
		return this.#select(id, () => void this.engine.chats.showVersion({ version: id }, context).catch(toastError));
	}

	selectChat(id: number | undefined) {
		return this.#select(id);
	}

	#select(id: number | undefined, leaving?: () => void) {
		const load = this.drafts.generation;
		return this.overlays.leaveChat(id !== this.session.id, async () => {
			if (load !== this.drafts.generation) return;
			leaving?.();
			this.showView("chat");
			const opened = this.#open(id).catch(toastError);
			if (id === undefined) this.composer.focus();
			return opened;
		});
	}

	showView(view: PanelView) {
		this.view.value = view;
	}

	async mention(entries: readonly Pick<WorkspaceEntry, "path" | "kind">[]) {
		this.overlays.close(false);
		this.showView("chat");
		await nextTick();
		this.composer.insertText(entries.map(({ path, kind }) => mentionOf(path, kind === "directory")).join(" "));
	}

	async showInWorkspace(path: string) {
		this.overlays.close(false);
		this.showView("workspace");
		await this.workspace.reveal(path).catch(toastError);
		document.querySelector<HTMLElement>(`#entries [data-path="${CSS.escape(path)}"] .entry-main`)?.focus();
	}

	async addDropped(dropped: Promise<readonly LocalFile[]>) {
		const draft = this.drafts.generation;
		const files = await dropped;
		if (draft !== this.drafts.generation) return this.#keepAndMention(files, () => false);
		const inFolders = files.filter(({ path }) => path.includes("/"));
		await this.composer.attachments.addFiles(files.filter(({ path }) => !path.includes("/")).map(({ file }) => file));
		await this.#keepAndMention(inFolders, () => draft === this.drafts.generation);
	}

	async #keepAndMention(files: readonly LocalFile[], stillHere: () => boolean) {
		if (!files.length) return;
		try {
			const added = await this.workspace.uploads.upload(files, WORKSPACE, "keep");
			if (!added.length) return;
			const mentions = new Set(added.map((path) => {
				const [name, inside] = path.slice(WORKSPACE.length + 1).split("/", 2);
				return mentionOf(`${WORKSPACE}/${name}`, inside !== undefined);
			}));
			if (stillHere()) this.composer.appendText([...mentions].join(" "));
			toast(added.length === 1 ? t("workspace.saved", nameOf(added[0]!)) : t("workspace.savedCount", added.length));
		} catch (error) {
			toastError(error);
		}
	}

	#openFile(file: OpenedFile, anchor: HTMLElement, reopen: () => Promise<OpenedFile | null>, fromChat: boolean) {
		const current = this.overlays.current.value;
		this.overlays.open({
			id: "file", kind: "sheet", anchor: current?.id === "file" ? current.anchor : anchor, component: FileSheet,
			props: { controller: this, file, reopen, fromChat },
		});
	}

	async previewWorkspaceFile(path: string, anchor: HTMLElement) {
		const reopen = () => this.engine.workspace.open({ path }, context);
		try {
			const file = await reopen();
			if (file) this.#openFile(file, anchor, reopen, false);
			else toast(t("problem.missingFile", nameOf(path)), "error");
		} catch (error) {
			toastError(error);
		}
	}

	/** `path` is as the open chat names it. */
	async openChatFile(path: string, action: string | undefined, anchor: HTMLElement) {
		const reopen = () => this.session.chat || !isWithin(WORKSPACE, path) ? this.session.opened.openFile({ path }, context) : this.engine.workspace.open({ path }, context);
		try {
			const file = await reopen();
			if (!file) toast(t("problem.missingFile", nameOf(path)), "error");
			else if (action === "download") download(await this.workspace.blob(file), shownName(file.path));
			else this.#openFile(file, anchor, reopen, this.view.value === "chat");
		} catch (error) {
			toastError(error);
		}
	}

	followFileLink(event: MouseEvent) {
		const button = (event.target as Element).closest<HTMLElement>("[data-file-action]");
		const path = button?.closest<HTMLElement>("[data-file]")?.dataset.file;
		if (!button || !path) return;
		if (button.dataset.fileAction !== "folder") return void this.openChatFile(path, button.dataset.fileAction, button);
		this.overlays.close(false);
		this.showView("workspace");
		void this.workspace.open(path);
	}

	openTrash(anchor: HTMLElement) {
		this.overlays.open({ id: "trash", kind: "sheet", anchor, component: TrashSheet, props: { controller: this } });
	}

	openSettings(anchor = this.settingsButton.value) {
		if (!anchor) return;
		this.overlays.open({ id: "settings", kind: "sheet", anchor, component: SettingsSheet, props: { controller: this } });
	}

	openProviderEditor(provider?: string) {
		const anchor = this.settingsButton.value;
		if (!anchor) return;
		this.overlays.open({ id: "provider", kind: "sheet", anchor, component: ProviderEditorSheet, props: { controller: this, provider } });
	}

	openModelMenu(defaultAnchor?: HTMLElement) {
		if (this.session.configuring) return;
		const anchor = defaultAnchor ?? this.composer.modelButton.value;
		if (this.overlays.current.value?.id === "model") return this.overlays.close();
		if (!anchor || !this.session.engine) return;
		if (!this.store.connected.value.length) return this.openProviderEditor();
		this.overlays.open({
			id: "model", kind: "popover", anchor, component: ModelMenu, stack: !!defaultAnchor,
			props: { controller: this, forDefault: !!defaultAnchor },
		});
	}

	openThinkingMenu() {
		if (this.overlays.current.value?.id === "thinking") return this.overlays.close();
		const anchor = this.composer.thinkingButton.value;
		if (!anchor || this.session.configuring) return;
		this.overlays.open({ id: "thinking", kind: "popover", anchor, align: "end", component: ThinkingMenu, props: { controller: this } });
	}

	requestStop(anchor: HTMLElement) {
		const { chat } = this.session;
		if (!chat) return;
		if (!this.store.queue.value.length) return void chat.abort(context).catch(toastError);
		this.overlays.open({
			id: "stop", kind: "popover", anchor, align: "end", boundary: this.composer.dock.value,
			component: StopConfirmMenu, props: { controller: this },
		});
	}
}
