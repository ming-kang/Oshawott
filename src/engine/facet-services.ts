import type { MutableModels } from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import type { Browser } from "../contracts/browser.ts";
import type { Principal } from "../contracts/hosts.ts";
import { ChordError, type Reference } from "../lib/chord.ts";
import type { ConversationActivity } from "./activity.ts";
import type { Chats } from "./chats.ts";
import type { FileDeletes } from "./file-deletes.ts";
import type { LoginSessions } from "./oauth.ts";
import type { Providers } from "./providers.ts";
import type { TabLeases } from "./tab-leases.ts";
import type { ChatTitles } from "./titles.ts";
import type { Workspace } from "./workspace/workspace.ts";

export interface EngineServices {
	readonly harness: Harness;
	readonly models: MutableModels;
	readonly providers: Providers;
	readonly logins: LoginSessions;
	readonly workspace: Workspace;
	readonly fileDeletes: FileDeletes;
	readonly chats: Chats;
	readonly now: () => number;
	readonly activity: ConversationActivity;
	readonly titles: ChatTitles;
	readonly leases: TabLeases;
	readonly browser: <T>(use: (browser: Reference<typeof Browser>) => Promise<T>) => Promise<T>;
	readonly onError: (error: unknown) => void;
}

export function requirePanel(principal: Principal) {
	if (principal.kind !== "panel") throw new ChordError({ code: "forbidden", message: "Only a panel may use the engine." });
}
