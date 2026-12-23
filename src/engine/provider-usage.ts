import type { ConversationId } from "@earendil-works/pi-durable";
import type { ModelRef, ProviderRemoval, ProviderUsage } from "../contracts/providers.ts";
import { chatTitle } from "./chats.ts";
import type { ChatsState, SettingsState } from "./docs.ts";

export async function providerUsage(
	provider: string, { chats }: Readonly<ChatsState>, { defaultModel }: Readonly<SettingsState>,
	modelOf: (id: ConversationId) => Promise<ModelRef | null | undefined>,
): Promise<ProviderUsage> {
	const using: ProviderUsage["chats"] = [];
	for (const chat of chats) {
		const versions: ProviderUsage["chats"][number]["versions"] = [];
		for (const { id } of chat.versions) {
			const model = await modelOf(id as ConversationId);
			if (model?.provider === provider) versions.push({ id, modelId: model.modelId });
		}
		if (versions.length) using.push({ id: chat.id, title: chatTitle(chat), versions });
	}
	return { defaultModel: defaultModel?.provider === provider ? defaultModel.modelId : null, chats: using };
}

export function sameUsage(reviewed: ProviderRemoval["expected"], current: ProviderUsage): boolean {
	const models = new Map(reviewed.versions.map((version) => [version.id, version.modelId]));
	const versions = current.chats.flatMap((chat) => chat.versions);
	return reviewed.defaultModel === current.defaultModel && models.size === versions.length
		&& versions.every((version) => models.get(version.id) === version.modelId);
}
