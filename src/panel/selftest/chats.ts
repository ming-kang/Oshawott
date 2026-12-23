import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import type { EngineRefs } from "../session.ts";
import { click, until } from "./dom.ts";

export async function createNamedChat({ chats }: EngineRefs, title: string) {
	const id = await chats.createChat({}, BACKGROUND_CONTEXT);
	await chats.renameChat({ id, title }, BACKGROUND_CONTEXT);
	return id;
}

export async function newChat() {
	if (!document.querySelector("#chat-menu")) click("#chats-toggle");
	(await until(() => document.querySelector<HTMLElement>("#chat-menu #chat-option-0"))).click();
}
