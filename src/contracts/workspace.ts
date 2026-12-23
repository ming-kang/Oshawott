import { arr, bool, int, method, nul, num, obj, oneOf, opt, remote, type Static, str, union } from "../lib/chord.ts";
import { EngineHost } from "./hosts.ts";

export const WorkspaceUsage = obj({
	used: int(), limit: int(),
	/** Bytes of the deleted files that can still be restored, part of `used`. */
	trash: int(),
	/** Changes with every change to any file. */
	revision: int(),
	/** Files of a version before 0.5 that did not fit into the workspace yet. */
	unimported: int(),
});
export type WorkspaceUsage = Static<typeof WorkspaceUsage>;

const EntryKind = oneOf("file", "directory");
export const WorkspaceEntry = obj({ path: str(), kind: EntryKind, size: int(), mtimeMs: num() });
export type WorkspaceEntry = Static<typeof WorkspaceEntry>;

const Content = obj({ id: str({ min: 1, max: 100 }), size: int({ min: 0 }) });
/** `parts` name contents of the content store, which the panel reads and writes itself: file bytes never cross the Port. */
export const OpenedFile = obj({ path: str(), size: int(), mtimeMs: num(), parts: arr(Content) });
export type OpenedFile = Static<typeof OpenedFile>;

export const TrashedEntry = obj({ id: str(), from: str(), kind: EntryKind, size: int(), at: num() });
export type TrashedEntry = Static<typeof TrashedEntry>;

const Path = str({ min: 1, max: 4_000 });
const Paths = arr(Path, { min: 1, max: 10_000 });

/** Every path is absolute, `/workspace` or below. */
export const Workspace = remote("oshawott.workspace", {
	version: 1,
	params: {},
	hostAddress: () => EngineHost(),
	state: { usage: WorkspaceUsage },
	methods: {
		/** Null if there is no such directory. */
		list: method(obj({ path: Path }), union([arr(WorkspaceEntry), nul()])),
		/** Best matches first; the latest files for an empty query. */
		search: method(obj({ query: str({ max: 500 }), limit: int({ min: 1, max: 200 }) }), arr(WorkspaceEntry)),
		open: method(obj({ path: Path }), union([OpenedFile, nul()])),
		/** Every file at or below these paths. */
		files: method(obj({ paths: Paths }), arr(OpenedFile)),
		/** Which of these paths exist. */
		taken: method(obj({ paths: Paths }), arr(str())),
		/** Commits contents the panel stored; a file that is there moves to the trash with `replace`, otherwise the new one gets another name. */
		add: method(obj({ path: Path, parts: arr(Content, { max: 1 }), replace: bool() }), str()),
		createFolder: method(obj({ path: Path }), str()),
		rename: method(obj({ path: Path, name: str({ min: 1, max: 255 }) }), str()),
		move: method(obj({ paths: Paths, to: Path }), arr(str())),
		copy: method(obj({ paths: Paths, to: Path }), arr(str())),
		/** Returns the trash ids `restore` takes. */
		remove: method(obj({ paths: Paths }), arr(str())),
		trash: method(undefined, arr(TrashedEntry)),
		restore: method(obj({ ids: arr(str(), { min: 1 }) }), arr(str())),
		/** Deletes for good; everything in the trash without `ids`. */
		purge: method(obj({ ids: opt(arr(str(), { min: 1 })) })),
	},
});
