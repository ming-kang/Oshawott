import type { CredentialStore, MutableModels } from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import { ChordError, type Context } from "../lib/chord.ts";
import type { KeyedSerial } from "../lib/serial.ts";
import type { ConversationActivity } from "./activity.ts";
import { groupOf, WorkspaceDoc } from "./docs.ts";
import type { FileBackend } from "./files.ts";
import type { LoginSessions } from "./oauth.ts";
import type { Providers } from "./providers.ts";
import type { ChatTitles } from "./titles.ts";

export interface EngineServices {
	readonly harness: Harness;
	readonly models: MutableModels;
	readonly credentials: CredentialStore;
	readonly providers: Providers;
	readonly logins: LoginSessions;
	readonly files: FileBackend;
	readonly now: () => number;
	readonly activity: ConversationActivity;
	readonly titles: ChatTitles;
	readonly onError: (error: unknown) => void;
}

export interface FacetServices extends EngineServices {
	readonly chatLine: KeyedSerial<number>;
}

export async function withVersionLock<T>(services: FacetServices, id: number, ctx: Context, operation: () => Promise<T>) {
	const chat = (await services.harness.snapshot(WorkspaceDoc, ctx))?.chats.find((item) => item.id === id);
	const group = chat ? groupOf(chat) : id;
	return services.chatLine.run(group, () => group === id ? operation() : services.chatLine.run(id, operation));
}

export function forbidden(): never {
	throw new ChordError({ code: "forbidden", message: "Only a panel may use the workspace." });
}

export const gone = (id: number) => new ChordError({ code: "gone", message: `No chat ${id}` });
