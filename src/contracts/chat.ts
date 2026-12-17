import type { ConversationView, Cursor, EntryId, EntryRecord, ModelRef as DurableModelRef, Page } from "@earendil-works/pi-durable";
import { arr, bool, bytes, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, typed, union, unknown } from "../lib/chord.ts";
import { MAX_ATTACHMENTS, MAX_TEXT_ATTACHMENT_BYTES } from "../lib/attachments.ts";
import { EngineHost } from "./hosts.ts";

/** A whole conversation's images may appear base64-encoded in one conversation-view part. */
/** Fallback limits for a model whose provider declares neither: applied at discovery and in the editor. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 16_384;
export const PANEL_LINK_LIMITS = { part: 256 * 1024 * 1024, decoded: 512 * 1024 * 1024 } as const;

export const ModelRef = obj({ provider: str(), modelId: str() });
export type ModelRef = DurableModelRef;

export const ModelApi = oneOf("openai-responses", "anthropic-messages", "openai-completions");
export type ModelApi = Static<typeof ModelApi>;
export const ThinkingLevel = oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max");
export type ThinkingLevel = Static<typeof ThinkingLevel>;
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export const ModelConfig = obj({
	id: str({ min: 1, max: 500 }),
	name: str({ min: 1, max: 500 }),
	contextWindow: int({ min: 1 }),
	maxTokens: int({ min: 1 }),
	vision: bool(),
	thinkingLevels: arr(ThinkingLevel, { max: THINKING_LEVELS.length }),
});
export type ModelConfig = Static<typeof ModelConfig>;

/** Non-secret custom provider configuration. API keys never belong to this document or the Panel state. */
export const ProviderProfile = obj({
	id: str({ min: 1, max: 100 }),
	name: str({ min: 1, max: 100 }),
	baseUrl: str({ min: 1, max: 2048 }),
	api: ModelApi,
	models: arr(ModelConfig, { max: 512 }),
});
export type ProviderProfile = Static<typeof ProviderProfile>;

export const ModelSummary = obj({
	id: str(), name: str(), vision: bool(), contextWindow: int(), maxTokens: int(), thinkingLevels: arr(ThinkingLevel),
});
export type ModelSummary = Static<typeof ModelSummary>;

export const ProbeModelsResult = obj({
	models: arr(ModelConfig),
	truncated: bool(),
});
export type ProbeModelsResult = Static<typeof ProbeModelsResult>;

export const ProviderSummary = obj({
	id: str(),
	name: str(),
	kind: oneOf("builtin", "custom"),
	baseUrl: str(),
	api: union([ModelApi, nul()]),
	configured: bool(),
	auth: union([oneOf("api_key", "oauth"), nul()]),
	/** Whether an API key can be entered for this provider. */
	apiKey: bool(),
	/** Account sign-in, when the provider has a flow a browser can complete. */
	oauth: union([obj({ label: str() }), nul()]),
	models: arr(ModelSummary),
	refreshing: bool(),
	discoveryError: union([str(), nul()]),
});
export type ProviderSummary = Static<typeof ProviderSummary>;

const LoginPrompt = obj({
	id: str(),
	/** `code` is an authorization code pasted from the provider's page. */
	kind: oneOf("text", "secret", "code", "select"),
	message: str(),
	placeholder: str(),
	options: arr(obj({ id: str(), label: str() })),
});
type LoginPrompt = Static<typeof LoginPrompt>;

export const LoginError = oneOf("timeout", "denied", "expired", "mismatch", "missing_code", "network", "http", "unknown");
export type LoginError = Static<typeof LoginError>;

/** What a Panel may know about an account sign-in the Engine is running: never a token, a verifier or a provider response. */
export const LoginView = obj({
	id: str(),
	provider: str(),
	status: oneOf("pending", "done", "failed", "cancelled"),
	/** The HTTPS authorization or verification page, opened only by the user's click. */
	url: union([str(), nul()]),
	userCode: union([str(), nul()]),
	expiresAt: union([num(), nul()]),
	progress: union([str(), nul()]),
	prompt: union([LoginPrompt, nul()]),
	error: union([LoginError, nul()]),
	httpStatus: union([int(), nul()]),
});
export type LoginView = Static<typeof LoginView>;

/**
 * A switch of the Workspace; `confirmActions` asks before each action that changes a page, `nativeInput` acts with the
 * browser's own input (Chromium's debugger) where it can.
 */
export const Preference = oneOf("autoTitle", "autoCompaction", "autoRetry", "confirmActions", "nativeInput");
export type Preference = Static<typeof Preference>;
export const Preferences = obj({ autoTitle: bool(), autoCompaction: bool(), autoRetry: bool(), confirmActions: bool(), nativeInput: bool() });
export type Preferences = Static<typeof Preferences>;
/** Each switch until the user sets it: automatic titles and confirmations are opt-in. */
export const PREFERENCE_DEFAULTS: Readonly<Preferences> = {
	autoTitle: false, autoCompaction: true, autoRetry: true, confirmActions: false, nativeInput: true,
};

/** `allowSite`: allow eligible actions on this exact HTTP(S) origin until the user's next message. */
export const ApprovalDecision = oneOf("allow", "deny", "allowSite");
export type ApprovalDecision = Static<typeof ApprovalDecision>;
/** An action waiting for the user's yes or no: the tool, what it acts on (an element, a URL) and the site. */
export const ApprovalView = obj({ id: str(), tool: str(), target: str(), site: str(), origin: opt(str()) });
export type ApprovalView = Static<typeof ApprovalView>;

export const ChatConfiguration = obj({ model: ModelRef, thinkingLevel: opt(ThinkingLevel) });
export type ChatConfiguration = Static<typeof ChatConfiguration>;

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export const BusyMode = oneOf("steer", "followUp");
export type BusyMode = Static<typeof BusyMode>;
export const DEFAULT_BUSY_MODE: BusyMode = "steer";
const QueueUpdateResult = oneOf("updated", "not_found");
type QueueUpdateResult = Static<typeof QueueUpdateResult>;
const QueueCancelResult = oneOf("aborted", "already_placed", "settled", "not_found");
type QueueCancelResult = Static<typeof QueueCancelResult>;

const ChatFile = obj({ path: str(), size: int(), mtimeMs: num() });
export const UploadResult = oneOf("uploaded", "exists", "quota", "invalid");
export type UploadResult = Static<typeof UploadResult>;

export const AttachmentInput = obj({
	id: str({ min: 1, max: 100 }),
	name: str({ min: 1, max: 500 }),
	mimeType: str({ max: 200 }),
	data: bytes({ max: MAX_TEXT_ATTACHMENT_BYTES }),
});
export type AttachmentInput = Static<typeof AttachmentInput>;
const AttachmentInputs = arr(AttachmentInput, { max: MAX_ATTACHMENTS });

/** `approval`: an action waits for the user's yes or no. */
export const ChatStatus = oneOf("idle", "running", "retrying", "waiting", "failed", "approval");
export type ChatStatus = Static<typeof ChatStatus>;
/**
 * Where a version branched from its group: the chat it was made from, the last entry of that chat's history it keeps
 * (null when it keeps none), and the original user input it is a version of.
 */
export const ChatFork = obj({ parent: int(), at: union([int(), nul()]), slot: obj({ chat: int(), entry: int() }) });
export type ChatFork = Static<typeof ChatFork>;
/**
 * Edits and regenerations are versions of one conversation: `group` is its first chat's id, and the list shows the
 * group once, as its `shown` version. Every version carries the group's title.
 */
export const ChatSummary = obj({
	id: int(), title: str(), createdAt: num(), updatedAt: num(), status: ChatStatus,
	group: int(), shown: bool(), fork: union([ChatFork, nul()]),
});
export type ChatSummary = Static<typeof ChatSummary>;

/** What still uses a provider: the default's model id and each chat's, with the chat's group title. */
export const ProviderUsage = obj({
	defaultModel: union([str(), nul()]),
	chats: arr(obj({ id: int(), group: int(), title: str(), modelId: str() })),
});
export type ProviderUsage = Static<typeof ProviderUsage>;

/** `expected` is required with a replacement. Only model references matter, not group titles or display order. */
const ProviderRemoval = obj({
	provider: str(), replacement: opt(ModelRef),
	expected: opt(obj({ defaultModel: union([str(), nul()]), chats: arr(obj({ id: int(), modelId: str() })) })),
});
export type ProviderRemoval = Static<typeof ProviderRemoval>;
export const PROVIDER_USAGE_CHANGED = "provider_usage_changed";

const MAX_INSTRUCTIONS_CHARS = 100_000;

export const Workspace = remote("oshawott.workspace", {
	version: 15,
	params: {},
	hostAddress: () => EngineHost(),
	state: {
		chats: arr(ChatSummary),
		defaultModel: union([ModelRef, nul()]),
		defaultThinkingLevel: ThinkingLevel,
		busyMode: BusyMode,
		preferences: Preferences,
		instructions: str(),
		providers: arr(ProviderSummary),
		logins: arr(LoginView),
	},
	methods: {
		/** `title` empty or absent: the chat takes its first message's beginning when it is sent. */
		createChat: method(obj({ title: opt(str()) }), int()),
		/**
		 * Removes the chat and every other version of it from the list (stopping their runs) and deletes their files;
		 * their records stay in storage.
		 */
		deleteChat: method(obj({ id: int() })),
		/** Renames the chat's group. Empty titles restore the first-message fallback but still count as a manual title decision. */
		renameChat: method(obj({ id: int(), title: str({ max: 500 }) })),
		/**
		 * Starts a new version of `id` from its history before the user entry `entry` and resends that input (its text
		 * replaced by `text` when given). The original version is unchanged; the new one is the group's shown version.
		 */
		forkChat: method(obj({ id: int(), entry: typed<EntryId>(int()), text: opt(str({ max: 1_000_000 })), requestId: str({ min: 1, max: 200 }) }), int()),
		/** Makes `id` the version its group shows in the list. */
		showVersion: method(obj({ id: int() })),
		setPreference: method(obj({ key: Preference, enabled: bool() })),
		/** Blank text restores the built-in instructions; both return the instructions now in effect. */
		setInstructions: method(obj({ instructions: str({ max: MAX_INSTRUCTIONS_CHARS }) }), str()),
		resetInstructions: method(undefined, str()),
		setApiKey: method(obj({ provider: str(), key: str({ min: 1 }) })),
		/**
		 * Signs out or forgets the API key: cancels any pending sign-in and deletes the provider's stored credential. The
		 * default and the chats using the provider move to `replacement`; without one the default is cleared.
		 */
		removeCredential: method(ProviderRemoval),
		/** Starts an account sign-in, or returns the one already pending for this provider. */
		startLogin: method(obj({ provider: str() }), str()),
		answerLogin: method(obj({ id: str(), promptId: str(), value: str({ max: 8192 }) })),
		cancelLogin: method(obj({ id: str() })),
		dismissLogin: method(obj({ id: str() })),
		/** A chat whose model the profile no longer lists keeps it, unavailable until the user chooses another. */
		saveProvider: method(obj({ profile: ProviderProfile, key: opt(str({ min: 1 })) })),
		/** The default and the chats using the provider move to `replacement`; without one the default is cleared. */
		deleteProvider: method(ProviderRemoval),
		providerUsage: method(obj({ provider: str() }), ProviderUsage),
		refreshProvider: method(obj({ provider: str() })),
		probeModels: method(
			obj({ provider: opt(str()), baseUrl: str({ min: 1, max: 2048 }), api: ModelApi, key: opt(str({ min: 1 })) }),
			ProbeModelsResult,
		),
		setDefaultConfiguration: method(ChatConfiguration),
		setBusyMode: method(BusyMode),
	},
});

const PanelEntryQuery = obj({
	minEntryId: opt(typed<EntryId>(int())), maxEntryId: opt(typed<EntryId>(int())), order: opt(oneOf("ascending", "descending")),
});
type PanelEntryQuery = Static<typeof PanelEntryQuery>;

export const Chat = remote("oshawott.chat", {
	version: 12,
	params: { id: int() },
	hostAddress: () => EngineHost(),
	state: {
		/** Null until Durable produces its first conversation view. */
		view: typed<ConversationView | null>(unknown()),
		/** The tab the page tools act on; null before the first message and after that tab is closed. */
		target: union([int(), nul()]),
		approvals: arr(ApprovalView),
	},
	methods: {
		/**
		 * Admits the user's text. `requestId` makes a retried send land once; `tabId` is the tab the panel shows,
		 * the page tools' default target from now on; `whenBusy` steers the running run or queues a follow-up.
		 */
		send: method(
			obj({
				text: str({ max: 1_000_000 }),
				requestId: str({ min: 1, max: 200 }),
				tabId: opt(int()),
				whenBusy: opt(BusyMode),
				attachments: opt(AttachmentInputs),
			}),
			int(),
		),
		/** Edit content and/or delivery while queued. Removed attachment paths must belong to that queued message. */
		updateQueued: method(
			obj({
				id: int(), text: opt(str({ max: 1_000_000 })), whenBusy: opt(BusyMode),
				requestId: opt(str({ min: 1, max: 200 })),
				attachments: opt(AttachmentInputs), removeAttachments: opt(arr(str(), { max: MAX_ATTACHMENTS })),
			}),
			QueueUpdateResult,
		),
		cancelQueued: method(obj({ id: int() }), QueueCancelResult),
		/** Continue an idle failed run: tries again from where it stopped, placing any inputs left queued. */
		continueQueued: method(undefined, int()),
		decide: method(obj({ id: str(), decision: ApprovalDecision })),
		abort: method(),
		/** Cancel the old run and its queued inputs, then start a new context without deleting this chat's files. */
		reset: method(),
		/** Updates both in one transaction; an omitted thinking level is clamped from this chat's current level. */
		configure: method(ChatConfiguration),
		/** Raw immutable transcript pages; ConversationTranscript merges them with the watched window. */
		entries: method(
			obj({ query: PanelEntryQuery, limit: int({ min: 1, max: 200 }), cursor: opt(typed<Cursor>(unknown())) }),
			typed<Page<EntryRecord, Cursor>>(unknown()),
		),
		/** The chat's files below `/workspace`, by path relative to it. */
		files: method(undefined, arr(ChatFile)),
		readFile: method(obj({ path: str() }), bytes({ max: MAX_FILE_BYTES })),
		uploadFile: method(obj({ name: str({ min: 1, max: 500 }), data: bytes({ max: MAX_FILE_BYTES }) }), UploadResult),
		/** False if any selected file changed or disappeared; nothing is deleted in that case. */
		removeFiles: method(obj({ files: arr(ChatFile, { min: 1 }) }), bool()),
	},
});
