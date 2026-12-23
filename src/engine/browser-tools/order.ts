import { hook, LiveDoc, type ToolRegistration, ToolTask } from "@earendil-works/pi-durable";

/**
 * Calls of one turn run in order when one of them is sequential. An action then stands on the ones before it: after one that
 * failed, the rest of the turn's actions would act on a page the model did not expect.
 */
export function stopAfterFailure(tools: readonly ToolRegistration<any, any, any>[]) {
	const actions = new Set(tools.filter((tool) => tool.executionMode === "sequential").map((tool) => tool.name));
	return hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			if (call.parent || !actions.has(call.name)) return undefined;
			for (const slot of (await api.snapshot(LiveDoc, api.conversationId, context))?.tools ?? []) {
				if (slot.callId === call.id) break;
				if (!actions.has(slot.name) || slot.entry === undefined) continue;
				const [result] = (await api.entry(slot.entry, context))?.model ?? [];
				if (result?.role === "toolResult" && result.isError) return { block: `Not run: ${slot.name} before it in this turn failed.` };
			}
			return undefined;
		},
	});
}
