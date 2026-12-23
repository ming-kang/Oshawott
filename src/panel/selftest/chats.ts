import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import type { EngineRefs } from "../session.ts";

export async function createNamedChat({ chats }: EngineRefs, title: string) {
	const id = await chats.createChat({}, BACKGROUND_CONTEXT);
	await chats.renameChat({ id, title }, BACKGROUND_CONTEXT);
	return id;
}
