import type { ConversationView, Cursor, EntryId, EntryRecord, Page } from "@earendil-works/pi-durable";
import { arr, bool, bytes, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, uncheckedAs, union, unknown } from "../lib/chord.ts";
import { MAX_ATTACHMENTS, MAX_TEXT_ATTACHMENT_BYTES } from "../lib/attachments.ts";
import { MAX_FILE_BYTES } from "../lib/file-limits.ts";
import { EngineHost } from "./hosts.ts";
import { ChatConfiguration } from "./providers.ts";
import { BusyMode } from "./settings.ts";

export const PANEL_LINK_LIMITS = { part: 256 * 1024 * 1024, decoded: 512 * 1024 * 1024 } as const;

/** `allowSite` covers eligible actions on that exact origin until the user's next message. */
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
/** `at` is the last entry kept of `parent`, null for none; `slot` is the original user input this is another version of. */
export const ChatFork = obj({ parent: int(), at: union([int(), nul()]), slot: obj({ version: int(), entry: int() }) });
export type ChatFork = Static<typeof ChatFork>;
export const ChatVersion = obj({
	id: int(), createdAt: num(), updatedAt: num(), status: ChatStatus, fork: union([ChatFork, nul()]),
});
export type ChatVersion = Static<typeof ChatVersion>;
export const ChatSummary = obj({ id: int(), title: str(), current: int(), versions: arr(ChatVersion) });
export type ChatSummary = Static<typeof ChatSummary>;

/** `id` is a chat's; `version` is one of its versions', which is what `Chat({ id })` opens. */
export const Chats = remote("oshawott.chats", {
	version: 1,
	params: {},
	hostAddress: () => EngineHost(),
	state: { chats: arr(ChatSummary) },
	methods: {
		/** Returns the first version's id; a given configuration also becomes the default. */
		createChat: method(obj({ configuration: opt(ChatConfiguration) }), int()),
		/** Deletes the files; the conversation records stay in storage. */
		deleteChat: method(obj({ id: int() })),
		/** A blank title shows the first message's beginning and still stops automatic titles. */
		renameChat: method(obj({ id: int(), title: str({ max: 500 }) })),
		/** Resends the user input `entry` in a new version, makes that version current and returns its id. */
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
		view: uncheckedAs<ConversationView | null>(unknown()),
		/** The tab the page tools act on; null before the first message and after that tab is closed. */
		target: union([int(), nul()]),
		approvals: arr(ApprovalView),
	},
	methods: {
		/** A repeated `requestId` returns the first submission; `tabId` becomes the page tools' target. */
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
		updateQueued: method(
			obj({
				id: int(), text: opt(str({ max: 1_000_000 })), whenBusy: opt(BusyMode),
				requestId: opt(str({ min: 1, max: 200 })),
				attachments: opt(AttachmentInputs), removeAttachments: opt(arr(str(), { max: MAX_ATTACHMENTS })),
			}),
			QueueUpdateResult,
		),
		cancelQueued: method(obj({ id: int() }), QueueCancelResult),
		/** Retries a failed run from where it stopped, even with nothing queued. */
		continueQueued: method(undefined, int()),
		decide: method(obj({ id: str(), decision: ApprovalDecision })),
		abort: method(),
		/** Also cancels the run and its queued inputs; keeps the chat's files. */
		reset: method(),
		/** An omitted thinking level is clamped from the current one. */
		configure: method(ChatConfiguration),
		entries: method(
			obj({ query: PanelEntryQuery, limit: int({ min: 1, max: 200 }), cursor: opt(uncheckedAs<Cursor>(unknown())) }),
			uncheckedAs<Page<EntryRecord, Cursor>>(unknown()),
		),
		/** Paths are relative to `/workspace`. */
		files: method(undefined, arr(ChatFile)),
		readFile: method(obj({ path: str() }), bytes({ max: MAX_FILE_BYTES })),
		uploadFile: method(obj({ name: str({ min: 1, max: 500 }), data: bytes({ max: MAX_FILE_BYTES }) }), UploadResult),
		/** False, with nothing deleted, if any of the files changed or disappeared. */
		removeFiles: method(obj({ files: arr(ChatFile, { min: 1 }) }), bool()),
	},
});
