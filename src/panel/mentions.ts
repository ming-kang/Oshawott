import { WORKSPACE } from "../lib/workspace-path.ts";

const BARE = /^[\p{L}\p{N}_./+-]*[\p{L}\p{N}_/+-]$/u;
const MENTION = /(?<![\w.%+-])@(?:"([^"\n]+)"|([\p{L}\p{N}_./+-]+))/gu;

export function mentionOf(path: string, folder = false): string {
	const name = `${path.slice(WORKSPACE.length + 1)}${folder ? "/" : ""}`;
	return BARE.test(name) ? `@${name}` : `@"${name}"`;
}

/** The mention being typed at the end of `text`. */
export function openMention(text: string): { start: number; query: string } | undefined {
	const match = /(?<![\w.%+-])@("[^"\n]*|[^\s"@]*)$/.exec(text);
	return match ? { start: match.index, query: match[1]!.replace(/^"/, "") } : undefined;
}

type MentionPart = { readonly text: string; readonly path?: string; readonly folder?: boolean };

export function splitMentions(text: string): MentionPart[] {
	const parts: MentionPart[] = [];
	let at = 0;
	for (const match of text.matchAll(MENTION)) {
		const bare = match[2]?.replace(/\.+$/, "");
		const name = match[1] ?? bare!;
		if (bare !== undefined && !/(?:\/|\.[A-Za-z0-9]{1,10})$/.test(bare)) continue;
		const mention = match[1] === undefined ? `@${bare}` : match[0];
		if (match.index > at) parts.push({ text: text.slice(at, match.index) });
		parts.push({ text: mention, path: `${WORKSPACE}/${name.replace(/\/+$/, "")}`, folder: name.endsWith("/") });
		at = match.index + mention.length;
	}
	if (at < text.length) parts.push({ text: text.slice(at) });
	return parts;
}
