import type { Principal } from "../contracts/hosts.ts";
import { Settings } from "../contracts/settings.ts";
import type { FacetHost } from "../lib/chord.ts";
import { SettingsDoc } from "./docs.ts";
import { type EngineServices, requirePanel } from "./facet-services.ts";
import { currentInstructions, setInstructions } from "./instructions.ts";
import { toolErrorReport, ToolErrorsDoc } from "./tool-errors.ts";

export function serveSettings(host: FacetHost<Principal>, { harness, providers }: EngineServices) {
	host.serve(Settings, (_params, principal, self) => {
		requirePanel(principal);
		const settings = self.follow((observer, ctx) => harness.observeDoc(SettingsDoc, observer, ctx));
		const toolErrors = self.follow((observer, ctx) => harness.observeDoc(ToolErrorsDoc, observer, ctx));
		return {
			defaultModel: self.derive([settings], ([value]) => value.defaultModel),
			defaultThinkingLevel: self.derive([settings], ([value]) => value.defaultThinkingLevel),
			busyMode: self.derive([settings], ([value]) => value.busyMode),
			preferences: self.derive([settings], ([value]) => value.preferences),
			instructions: self.derive([settings], ([value]) => currentInstructions(value)),
			toolErrors: self.derive([toolErrors], ([value]) => value.total),
			setDefaultConfiguration: async (input, ctx) => {
				await providers.setDefault(input, ctx);
				return null;
			},
			setBusyMode: async (mode, ctx) => {
				await harness.commit(async (tx) => { (await tx.doc(SettingsDoc)).busyMode = mode; }, ctx);
				return null;
			},
			setPreference: async ({ key, enabled }, ctx) => {
				await harness.commit(async (tx) => { (await tx.doc(SettingsDoc)).preferences[key] = enabled; }, ctx);
				return null;
			},
			setInstructions: ({ instructions }, ctx) => harness.commit((tx) => setInstructions(tx, instructions), ctx),
			resetInstructions: (ctx) => harness.commit((tx) => setInstructions(tx, null), ctx),
			exportToolErrors: async (ctx) => toolErrorReport(await harness.snapshot(ToolErrorsDoc, ctx) ?? { total: 0, errors: [] }),
			clearToolErrors: async (ctx) => {
				await harness.commit(async (tx) => { Object.assign(await tx.doc(ToolErrorsDoc), { total: 0, errors: [] }); }, ctx);
				return null;
			},
		};
	});
}
