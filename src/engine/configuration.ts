import { clampThinkingLevel, getSupportedThinkingLevels, type MutableModels } from "@earendil-works/pi-ai";
import { AgentDoc, configure, type ConversationId, InboxDoc, type Tx } from "@earendil-works/pi-durable";
import type { ChatConfiguration, ThinkingLevel } from "../contracts/providers.ts";
import { problem } from "../lib/problems.ts";
import { requireContentVision } from "./attachments.ts";
import type { SettingsState } from "./docs.ts";

/** An omitted thinking level is clamped from `previous`. */
function resolved(models: MutableModels, input: ChatConfiguration, previous: ThinkingLevel): Required<ChatConfiguration> {
	const model = models.getModel(input.model.provider, input.model.modelId);
	if (!model) throw problem("problem.model", input.model.modelId);
	const thinkingLevel = input.thinkingLevel ?? clampThinkingLevel(model, previous);
	if (!getSupportedThinkingLevels(model).includes(thinkingLevel)) throw problem("problem.thinking", model.name, thinkingLevel);
	return { model: { ...input.model }, thinkingLevel };
}

export async function configureChat(tx: Tx, models: MutableModels, id: ConversationId, input: ChatConfiguration) {
	const agent = await tx.doc(AgentDoc, id);
	const configuration = resolved(models, input, agent.thinkingLevel ?? "off");
	for (const item of (await tx.doc(InboxDoc, id)).items) {
		if (item.mode !== "write") requireContentVision(models, configuration.model, item.content, true);
	}
	await configure(tx, id, configuration);
}

export function configureDefault(settings: SettingsState, models: MutableModels, input: ChatConfiguration) {
	const { model, thinkingLevel } = resolved(models, input, settings.defaultThinkingLevel);
	settings.defaultModel = model;
	settings.defaultThinkingLevel = thinkingLevel;
}
