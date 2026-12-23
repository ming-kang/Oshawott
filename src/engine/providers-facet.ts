import type { Principal } from "../contracts/hosts.ts";
import { Providers } from "../contracts/providers.ts";
import type { FacetHost } from "../lib/chord.ts";
import { type EngineServices, requirePanel } from "./facet-services.ts";

export function serveProviders(host: FacetHost<Principal>, { providers, logins, onError }: EngineServices) {
	host.serve(Providers, (_params, principal, self) => {
		requirePanel(principal);
		const list = self.follow((observer) => providers.observe(observer));
		const attempts = self.follow((observer) => logins.observe(observer));
		self.onLive(() => void providers.refreshCatalogs().catch(onError));
		return {
			providers: self.derive([list], ([value]) => value.list),
			logins: self.derive([attempts], ([value]) => value.items),
			setApiKey: async ({ provider, key }) => {
				await providers.setApiKey(provider, key);
				return null;
			},
			removeCredential: async (input, ctx) => {
				await providers.removeCredential(input, ctx);
				return null;
			},
			startLogin: async ({ provider }) => logins.start(provider),
			answerLogin: async ({ id, promptId, value }) => {
				logins.answer(id, promptId, value);
				return null;
			},
			cancelLogin: async ({ id }) => {
				logins.cancel(id);
				return null;
			},
			dismissLogin: async ({ id }) => {
				logins.dismiss(id);
				return null;
			},
			saveProvider: async ({ profile, key }, ctx) => {
				await providers.save(profile, key, ctx);
				return null;
			},
			deleteProvider: async (input, ctx) => {
				await providers.remove(input, ctx);
				return null;
			},
			providerUsage: ({ provider }, ctx) => providers.usage(provider, ctx),
			refreshProvider: async ({ provider }) => {
				await providers.refresh(provider);
				return null;
			},
			refreshCatalogs: async () => {
				await providers.refreshCatalogs();
				return null;
			},
			probeModels: (input) => providers.probeModels(input),
		};
	});
}
