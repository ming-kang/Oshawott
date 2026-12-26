import type { CredentialStore, ModelsStore, MutableModels } from "@earendil-works/pi-ai";
import { FileError } from "@earendil-works/pi-durable/env";
import { createRegistry, type Extension, Harness, type Storage, type WatchEnd } from "@earendil-works/pi-durable";
import type { Browser } from "../contracts/browser.ts";
import { PANEL_LINK_LIMITS } from "../contracts/chat.ts";
import { BrokerHost, EngineHost, type Principal, TabHost } from "../contracts/hosts.ts";
import { PAGE_LINK_LIMITS } from "../contracts/page.ts";
import { PREFERENCE_DEFAULTS } from "../contracts/settings.ts";
import { resolvePath, WORKSPACE } from "../lib/workspace-path.ts";
import { type Context, createHost, type Host, type HostError, type Link, type Reference } from "../lib/chord.ts";
import { type ActivitySnapshot, ConversationActivity } from "./activity.ts";
import { Attention } from "./attention.ts";
import { Badge } from "./badge.ts";
import { Chats, findVersion } from "./chats.ts";
import { cachedCompactionExtension, compactionOverrides } from "./compaction.ts";
import { type ChatRecord, ChatsDoc, type ChatsState, ProvidersDoc, SettingsDoc, type SettingsState } from "./docs.ts";
import { panelFacet } from "./facet.ts";
import { FileDeletes } from "./file-deletes.ts";
import { filesExtension } from "./files-tools.ts";
import { follow } from "./follow.ts";
import { syncInstructions } from "./instructions.ts";
import { adoptLegacyDocs } from "./legacy-docs.ts";
import { LoginSessions, type OAuthSetups } from "./oauth.ts";
import type { PdfReader } from "./pdf/reader.ts";
import { Providers } from "./providers.ts";
import { type FrameId, withBrowser } from "./remotes.ts";
import { scriptsExtension } from "./scripts.ts";
import { permissionsExtension } from "./approvals.ts";
import { ChatTitles } from "./titles.ts";
import { browserExtension } from "./browser-tools/extension.ts";
import { TabLeases } from "./tab-leases.ts";
import { ToolErrorsDoc, toolErrorsExtension } from "./tool-errors.ts";
import { WakeTimer } from "./wake-timer.ts";
import { ChatFiles, type Shell } from "./workspace/chat-files.ts";
import { importLegacyFiles } from "./workspace/legacy-import.ts";
import type { Workspace } from "./workspace/workspace.ts";

export interface EngineOptions {
	readonly storage: Storage;
	readonly models: MutableModels;
	readonly credentials: CredentialStore;
	readonly modelsStore?: ModelsStore;
	readonly broker: (context: Context) => Promise<Link>;
	readonly tab: (frame: FrameId, context: Context) => Promise<Link>;
	readonly workspace: Workspace;
	readonly shell?: Shell;
	readonly readPdf?: PdfReader;
	/** The database that held each chat's own files until 0.4. */
	readonly legacyFiles?: string;
	readonly fetch?: typeof fetch;
	readonly oauth?: OAuthSetups;
	readonly loginTimeoutMs?: number;
	readonly extensions?: readonly Extension[];
	readonly now?: () => number;
	readonly titleTimeoutMs?: number;
	readonly onError?: (error: HostError | unknown) => void;
}

export interface Engine {
	readonly host: Host<Principal>;
	readonly harness: Harness;
	acceptPanel(link: Link, instance: string): void;
	close(): Promise<void>;
}

export async function startEngine(options: EngineOptions, context: Context): Promise<Engine> {
	const onError = options.onError ?? ((error: unknown) => console.error("[oshawott engine]", error));
	const now = options.now ?? Date.now;
	const { models, credentials, workspace, shell } = options;
	let preferences = PREFERENCE_DEFAULTS;
	let closing = false;
	const reportOpen = (error: unknown) => {
		if (!closing) onError(error);
	};

	const host = createHost<Principal>({ address: EngineHost(), principal: { kind: "engine" }, onError });
	host.route(
		BrokerHost,
		{
			authorize: (principal) => principal.kind === "engine",
			resolve: async (_address, ctx) => ({ link: await options.broker(ctx), principal: { kind: "broker" } }),
		},
		context,
	);
	host.route(
		TabHost,
		{
			authorize: (principal) => principal.kind === "engine",
			resolve: async ({ params: frame }, ctx) => ({
				link: await options.tab(frame, ctx),
				principal: { kind: "tab", tabId: frame.tabId },
				limits: PAGE_LINK_LIMITS,
			}),
		},
		context,
	);
	const hostLoaded = Promise.withResolvers<void>();
	const browser = <T>(fn: (browser: Reference<typeof Browser>) => Promise<T>) => hostLoaded.promise.then(() => withBrowser(host, context, fn));

	const leases = new TabLeases((id) => activity.running(id));
	const browserTools = { host, nativeInput: () => preferences.nativeInput, models, leases };
	const registry = createRegistry();
	const installBrowser = () => registry.install(browserExtension(browserTools, preferences));
	installBrowser();
	registry.install(filesExtension({ fetch: options.fetch ?? ((input, init) => fetch(input, init)), readPdf: options.readPdf }));
	registry.install(scriptsExtension(host));
	registry.install(permissionsExtension({
		browser: browserTools,
		confirmActions: () => preferences.confirmActions,
		commit: (change, ctx) => harness.commit(change, ctx),
	}));
	registry.install(cachedCompactionExtension(async (id, ctx) => (await harness.conversation(id, ctx))?.context(ctx)));
	for (const extension of options.extensions ?? []) registry.install(extension);
	registry.install(toolErrorsExtension({ commit: (change, ctx) => harness.commit(change, ctx) }));

	const modelOverrides = compactionOverrides(models);
	const wakeTimer = new WakeTimer(now, () => harness.resume());
	const harness: Harness = await Harness.open(
		options.storage,
		{
			models,
			registry,
			settings: () => ({
				retry: { enabled: preferences.autoRetry },
				compaction: { enabled: preferences.autoCompaction, modelOverrides: modelOverrides() },
				afterFailedRun: "keep",
			}),
			env: async ({ conversationId, cwd }, ctx) => {
				const requireChat = async (ctx: Context) => {
					const found = findVersion(await harness.snapshot(ChatsDoc, ctx), conversationId);
					if (!found) throw new FileError("permission_denied", `No chat ${conversationId}`);
					return found.chat;
				};
				const env = new ChatFiles({
					workspace, chat: (await requireChat(ctx)).id, version: conversationId, shell,
					requireActive: async (ctx) => { await requireChat(ctx); },
				});
				if (cwd !== undefined) env.cwd = resolvePath(WORKSPACE, cwd);
				return env;
			},
			identity: { attribution: null },
			now,
			onWake: ({ active, at }) => {
				if (closing) return;
				wakeTimer.arm(at);
				void browser((browser) => browser.armWake({ active, at }, context)).catch(reportOpen);
			},
			onReport: (report) => onError(report),
		},
		context,
	);
	await adoptLegacyDocs(harness, context);
	await harness.commit(async (tx) => {
		await tx.doc(ProvidersDoc);
		await tx.doc(ToolErrorsDoc);
		await syncInstructions(tx);
	}, context);

	const logins = new LoginSessions({
		models, setups: options.oauth, now, timeoutMs: options.loginTimeoutMs,
		signedIn: (provider) => void providers.connected(provider).catch(reportOpen),
	});
	const providers = new Providers({ harness, models, credentials, modelsStore: options.modelsStore, logins, fetch: options.fetch, onError });
	await providers.restore();

	const badge = new Badge({ write: (text) => browser((browser) => browser.badge({ text }, context)), onError });
	const attention = new Attention({
		badge: (text) => badge.show(text), notifies: () => preferences.notifications,
		notify: (notice) => void browser((browser) => browser.notify(notice, context)).catch(reportOpen),
	});
	const activity = new ConversationActivity({ harness, now, onNews: (version, news) => attention.announce(version, news), onError });
	await activity.start(context);
	const reportEnd = (end: WatchEnd) => {
		if (end.kind === "failed") reportOpen(end.error);
	};
	const observations = await Promise.all([
		follow<ActivitySnapshot>(activity.observe, (snapshot) => attention.setActivity(snapshot), () => {}, context),
		follow<SettingsState>((observer) => harness.observeDoc(SettingsDoc, observer, context), (settings) => {
			const before = preferences;
			preferences = settings.preferences;
			const { nativeInput, pageCode } = preferences;
			if (pageCode !== before.pageCode) installBrowser();
			if (nativeInput !== before.nativeInput) void browser((browser) => browser.releaseNative({ forget: nativeInput }, context)).catch(reportOpen);
		}, reportEnd, context),
		follow<ChatsState>((observer) => harness.observeDoc(ChatsDoc, observer, context), (state, ctx) => {
			attention.setChats(state);
			activity.setChats(state.chats, ctx);
		}, reportEnd, context),
	]);

	const titles = new ChatTitles({ harness, models, timeoutMs: options.titleTimeoutMs });
	if (options.legacyFiles) {
		const chats = (await harness.snapshot(ChatsDoc, context))?.chats ?? [];
		await importLegacyFiles(workspace, chats as ChatRecord[], options.legacyFiles, onError).catch(onError);
	}
	const fileDeletes = new FileDeletes({ harness, workspace, onError });
	await fileDeletes.resume(context);
	await host.load([{
		name: "oshawott.panel",
		facet: panelFacet({ harness, models, providers, logins, workspace, fileDeletes, chats: new Chats(harness), now, activity, titles, leases, browser, onError }),
	}], context);
	hostLoaded.resolve();
	harness.resume();

	return {
		host,
		harness,
		acceptPanel(link, instance) {
			host.accept(link, { principal: { kind: "panel", instance }, limits: PANEL_LINK_LIMITS }, context);
		},
		async close() {
			closing = true;
			attention.close();
			badge.close();
			wakeTimer.close();
			await host.close(context);
			logins.close();
			providers.close();
			titles.close();
			for (const observation of observations) observation?.detach();
			activity.close();
			try {
				await harness.close(context);
			} finally {
				workspace.close();
			}
		},
	};
}
