import type { ConversationView, Cursor, EntryId, EntryRecord, Page } from "@earendil-works/pi-durable";
import { arr, bool, bytes, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, uncheckedAs, union, unknown } from "../lib/chord.ts";
import { MAX_ATTACHMENTS, MAX_TEXT_ATTACHMENT_BYTES } from "../lib/attachments.ts";
import { MAX_FILE_BYTES } from "../lib/file-limits.ts";
import { EngineHost } from "./hosts.ts";
import { ChatConfiguration } from "./providers.ts";
import { BusyMode } from "./settings.ts";

export const PANEL_LINK_LIMITS = { part: 256 * 1024 * 1024, decoded: 512 * 1024 * 1024 } as const;

/** `allowSite`: allow eligible actions on this exact HTTP(S) origin until the user's next message. */
export const ApprovalDecision = oneOf("allow", "deny", "allowSite");
export type ApprovalDecision = Static<typeof ApprovalDecision>;
export const ApprovalView = obj({ id: str(), tool: str(), target: str(), site: str(), origin: opt(str()), code: opt(str()) });
export type ApprovalView = Static<typeof ApprovalView>;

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

export const ChatStatus = oneOf("idle", "running", "retrying", "waiting", "failed", "approval");
export type ChatStatus = Static<typeof ChatStatus>;
/**
 * Where a version branched: the version it was made from, the last entry of that history it keeps (null when it keeps
 * none), and the original user input it is another version of.
 */
export const ChatFork = obj({ parent: int(), at: union([int(), nul()]), slot: obj({ version: int(), entry: int() }) });
export type ChatFork = Static<typeof ChatFork>;
/** One conversation, opened with `Chat({ id })`. */
export const ChatVersion = obj({
	id: int(), createdAt: num(), updatedAt: num(), status: ChatStatus, fork: union([ChatFork, nul()]),
});
export type ChatVersion = Static<typeof ChatVersion>;
/** Editing or regenerating a message adds a version to its chat; `current` is the version the chat opens. */
export const ChatSummary = obj({ id: int(), title: str(), current: int(), versions: arr(ChatVersion) });
export type ChatSummary = Static<typeof ChatSummary>;

/** In these methods `id` is a chat's and `version` one of its versions'. */
export const Chats = remote("oshawott.chats", {
	version: 1,
	params: {},
	hostAddress: () => EngineHost(),
	state: { chats: arr(ChatSummary) },
	methods: {
		/** Returns the new chat's first version. A given configuration also becomes the default. */
		createChat: method(obj({ configuration: opt(ChatConfiguration) }), int()),
		/** Stops the runs of every version and deletes their files; their records stay in storage. */
		deleteChat: method(obj({ id: int() })),
		/** An empty title restores the first message's beginning but still counts as the user's decision. */
		renameChat: method(obj({ id: int(), title: str({ max: 500 }) })),
		/**
		 * Starts a new version from `version`'s history before the user entry `entry`, resends that input (its text replaced
		 * by `text` when given), makes the new version current and returns it. The original version is unchanged.
		 */
		forkChat: method(
			obj({ version: int(), entry: uncheckedAs<EntryId>(int()), text: opt(str({ max: 1_000_000 })), requestId: str({ min: 1, max: 200 }), tabId: opt(int()) }),
			int(),
		),
		showVersion: method(obj({ version: int() })),
	},
});

const PanelEntryQuery = obj({
	minEntryId: opt(uncheckedAs<EntryId>(int())), maxEntryId: opt(uncheckedAs<EntryId>(int())), order: opt(oneOf("ascending", "descending")),
});
type PanelEntryQuery = Static<typeof PanelEntryQuery>;

export const Chat = remote("oshawott.chat", {
	version: 12,
	params: { id: int() },
	hostAddress: () => EngineHost(),
	state: {
		/** Null until Durable produces its first conversation view. */
		view: uncheckedAs<ConversationView | null>(unknown()),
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
		/** Removed attachment paths must belong to that queued message. */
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
		entries: method(
			obj({ query: PanelEntryQuery, limit: int({ min: 1, max: 200 }), cursor: opt(uncheckedAs<Cursor>(unknown())) }),
			uncheckedAs<Page<EntryRecord, Cursor>>(unknown()),
		),
		/** Paths are relative to `/workspace`. */
		files: method(undefined, arr(ChatFile)),
		readFile: method(obj({ path: str() }), bytes({ max: MAX_FILE_BYTES })),
		uploadFile: method(obj({ name: str({ min: 1, max: 500 }), data: bytes({ max: MAX_FILE_BYTES }) }), UploadResult),
		/** False if any selected file changed or disappeared; nothing is deleted in that case. */
		removeFiles: method(obj({ files: arr(ChatFile, { min: 1 }) }), bool()),
	},
});
