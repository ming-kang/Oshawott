import type { CredentialStore, ModelsStore, MutableModels } from "@earendil-works/pi-ai";
import { FileError } from "@earendil-works/pi-durable/env";
import { createRegistry, type Extension, Harness, type Storage, type Wake } from "@earendil-works/pi-durable";
import { Browser } from "../contracts/browser.ts";
import { PANEL_LINK_LIMITS, PREFERENCE_DEFAULTS } from "../contracts/chat.ts";
import { BrokerHost, EngineHost, type Principal, TabHost } from "../contracts/hosts.ts";
import { PAGE_LINK_LIMITS } from "../contracts/page.ts";
import { type Context, createHost, type Host, type HostError, type Link } from "../lib/chord.ts";
import { type ActivitySnapshot, ConversationActivity } from "./activity.ts";
import { ProvidersDoc, WorkspaceDoc, type WorkspaceState } from "./docs.ts";
import { panelFacet } from "./facet.ts";
import { writeInstructions } from "./instructions.ts";
import { LoginSessions, type OAuthSetups } from "./oauth.ts";
import { ChatTitles, TITLE_TIMEOUT_MS } from "./titles.ts";
import { Providers } from "./providers.ts";
import { ChatFiles, type FileBackend, resolvePath, WORKSPACE } from "./files.ts";
import { resumeFileDeletes } from "./files-lifecycle.ts";
import { filesExtension } from "./files-tools.ts";
import { browserExtension, using } from "./tools.ts";

export interface EngineOptions {
	readonly storage: Storage;
	readonly models: MutableModels;
	readonly credentials: CredentialStore;
	readonly modelsStore?: ModelsStore;
	readonly broker: (context: Context) => Promise<Link>;
	readonly tab: (tabId: number, context: Context) => Promise<Link>;
	readonly files: FileBackend;
	readonly fetch?: typeof fetch;
	/** Browser sign-in setups by provider ID; a provider with OAuth but no entry asks every question of the user. */
	readonly oauth?: OAuthSetups;
	/** Test hook for the bounded sign-in; production uses 15 minutes. */
	readonly loginTimeoutMs?: number;
	readonly extensions?: readonly Extension[];
	readonly now?: () => number;
	/** Test hook for the bounded title request; production uses 15 seconds. */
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
	const logins = new LoginSessions({ models: options.models, setups: options.oauth, now, timeoutMs: options.loginTimeoutMs });
	/** Observed before scheduling starts; until then the preferences' defaults only cover the open itself. */
	let preferences = PREFERENCE_DEFAULTS;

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
			resolve: async ({ params: { tabId } }, ctx) => ({
				link: await options.tab(tabId, ctx),
				principal: { kind: "tab", tabId },
				limits: PAGE_LINK_LIMITS,
			}),
		},
		context,
	);

	const registry = createRegistry();
	const confirming = () => preferences.confirmActions;
	registry.install(browserExtension({ host, confirmActions: confirming, nativeInput: () => preferences.nativeInput, models: options.models }));
	registry.install(filesExtension({ fetch: options.fetch ?? ((input, init) => fetch(input, init)), confirmActions: confirming }));
	for (const extension of options.extensions ?? []) registry.install(extension);

	let closing = false;
	let wakeTimer: ReturnType<typeof setTimeout> | undefined;
	// Durable arms its first wake while it opens, before the host has loaded; Chord refuses a hold until then.
	const loaded = Promise.withResolvers<void>();
	const armWake = (wake: Wake) => {
		if (closing) return;
		// The alarm wakes the Engine after its document was stopped; while the document lives, a local timer resumes
		// the harness instead, or sleeping tasks (retry backoffs) would wait for a wake that never comes.
		if (wakeTimer !== undefined) {
			clearTimeout(wakeTimer);
			wakeTimer = undefined;
		}
		// A timer can fire before `now()` reaches `at`. The harness would find nothing due and, with the wake unchanged,
		// never offer it again, so the timer waits out the rest itself.
		const resumeAt = (at: number) => {
			wakeTimer = setTimeout(() => {
				if (now() < at) return resumeAt(at);
				wakeTimer = undefined;
				harness.resume();
			}, Math.max(0, at - now()));
		};
		if (wake.at !== undefined) resumeAt(wake.at);
		void loaded.promise.then(() => using(host, Browser, {}, context, (browser) => browser.armWake({ active: wake.active, at: wake.at }, context))).catch(
			(error) => {
				if (!closing) onError(error);
			},
		);
	};

	const harness: Harness = await Harness.open(
		options.storage,
		{
			models: options.models,
			registry,
			settings: () => ({
				retry: { enabled: preferences.autoRetry },
				compaction: { enabled: preferences.autoCompaction },
				afterFailedRun: "keep",
			}),
			// Authorize against the current workspace, not a task's possibly older phase snapshot. Old tool handles
			// check again at each filesystem operation; a removed chat cannot write after its files are cleared.
			env: async ({ conversationId, cwd }, ctx) => {
				const requireActive = async (ctx: Context) => {
					const current = await harness.snapshot(WorkspaceDoc, ctx);
					if (!current?.chats.some((chat) => chat.id === conversationId)) {
						throw new FileError("permission_denied", `No chat ${conversationId}`);
					}
				};
				await requireActive(ctx);
				const files = new ChatFiles(options.files, conversationId, now, requireActive);
				if (cwd !== undefined) files.cwd = resolvePath(WORKSPACE, cwd);
				return files;
			},
			// No attribution headers: they would need a public page of this app to point at, and there is none.
			identity: { attribution: null },
			// One clock with the wake timer, which arms from the deadlines Durable stores on it.
			now,
			onWake: armWake,
			onReport: (report) => onError(report),
		},
		context,
	);
	await harness.commit(async (tx) => {
		await tx.doc(WorkspaceDoc);
		await tx.doc(ProvidersDoc);
	}, context);
	// Older workspaces gain the built-in global instructions; later edits update every chat in the same transaction.
	await harness.commit((tx) => writeInstructions(tx), context);
	const providers = new Providers({
		harness, models: options.models, credentials: options.credentials, modelsStore: options.modelsStore, logins, fetch: options.fetch, onError,
	});
	const storedProviders = await harness.snapshot(ProvidersDoc, context);
	await providers.restore(storedProviders?.custom ?? []);

	// The Engine owns the one Workspace observation: it sets the execution policy and feeds the status projection. It is
	// attached before `harness.resume()`, so no recovered run is scheduled under the defaults instead of the stored policy.
	const activity = new ConversationActivity({ harness, now, onError });
	await activity.start(context);
	// The toolbar button counts the chats waiting for the user's yes or no, so a question is seen with the panel closed.
	let desired = "";
	let written: string | undefined; // Unknown on startup: even an empty workspace must clear a stale badge.
	let writing = false;
	let retryBadge: ReturnType<typeof setTimeout> | undefined;
	let delay = 500;
	const flushBadge = async () => {
		if (closing || writing || written === desired) return;
		clearTimeout(retryBadge);
		retryBadge = undefined;
		writing = true;
		try {
			await loaded.promise;
			while (!closing && written !== desired) {
				const text = desired;
				await using(host, Browser, {}, context, (browser) => browser.badge({ text }, context));
				written = text;
				delay = 500;
			}
		} catch (error) {
			written = undefined;
			if (!closing) {
				if (delay === 500) onError(error);
				retryBadge = setTimeout(flushBadge, delay);
				delay = Math.min(delay * 2, 30_000);
			}
		} finally {
			writing = false;
		}
	};
	const showBadge = (snapshot: ActivitySnapshot) => {
		const waiting = new Set(snapshot.items.filter((item) => item.status === "approval").map((item) => item.group)).size;
		const text = waiting ? String(Math.min(waiting, 99)) : "";
		if (desired === text && retryBadge !== undefined) return;
		desired = text;
		void flushBadge();
	};
	const badgeObservation = await activity.observe({
		advance: (call) => { if (call.kind === "value") showBadge(call.value); },
		end: () => {},
	});
	showBadge(badgeObservation.value);
	const acceptWorkspace = (value: WorkspaceState | undefined, ctx: Context) => {
		const native = preferences.nativeInput;
		preferences = value?.preferences ?? PREFERENCE_DEFAULTS;
		// Switched off, native input lets go of every tab at once; switched on, it forgets that the user stopped it.
		if (preferences.nativeInput !== native) {
			const forget = preferences.nativeInput;
			void loaded.promise.then(() => using(host, Browser, {}, context, (browser) => browser.releaseNative({ forget }, context))).catch(
				(error) => {
					if (!closing) onError(error);
				},
			);
		}
		activity.setChats(value?.chats ?? [], ctx);
	};
	let workspaceRevision = 0;
	const workspaceObservation = await harness.observeDoc(WorkspaceDoc, {
		advance: (call, ctx) => {
			if (call.kind !== "value") return;
			workspaceRevision++;
			acceptWorkspace(call.value, ctx);
		},
		end: (end) => {
			if (!closing && end.kind === "failed") onError(end.error);
		},
	}, context);
	if (!workspaceObservation) throw new Error("The workspace document is unavailable.");
	if (workspaceRevision === 0) acceptWorkspace(workspaceObservation.value, context);
	const titles = new ChatTitles({ harness, models: options.models, timeoutMs: options.titleTimeoutMs ?? TITLE_TIMEOUT_MS });
	await resumeFileDeletes(harness, options.files, context, onError);
	// A finished sign-in changes the provider's auth, and the account decides which models it may use.
	const signedIn = new Set<string>();
	const loginObservation = await logins.observe({
		advance: (call) => {
			if (call.kind !== "value") return;
			for (const item of call.value.items) {
				if (item.status !== "done" || signedIn.has(item.id)) continue;
				signedIn.add(item.id);
				void providers.refresh(item.provider).catch(onError);
			}
		},
		end: () => {},
	});
	await host.load(
		[
			{
				name: "oshawott.panel",
				facet: panelFacet({
					harness, models: options.models, credentials: options.credentials, providers, logins,
					files: options.files, now, activity, titles, onError,
				}),
			},
		],
		context,
	);
	loaded.resolve();
	harness.resume();

	return {
		host,
		harness,
		acceptPanel(link, instance) {
			host.accept(link, { principal: { kind: "panel", instance }, limits: PANEL_LINK_LIMITS }, context);
		},
		async close() {
			// Links first: holders go `loading` and re-hold on the next Engine, instead of seeing their objects fail.
			closing = true;
			clearTimeout(retryBadge);
			clearTimeout(wakeTimer);
			await host.close(context);
			loginObservation.detach();
			logins.close();
			providers.close();
			titles.close();
			workspaceObservation.detach();
			badgeObservation.detach();
			activity.close();
			try {
				await harness.close(context);
			} finally {
				options.files.close?.();
			}
		},
	};
}
