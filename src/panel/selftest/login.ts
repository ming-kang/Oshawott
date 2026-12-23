import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import type { EngineRefs } from "../session.ts";
import { createNamedChat } from "./chats.ts";
import { click, control, input, until } from "./dom.ts";
import { pickBuiltin } from "./models.ts";

type Step = { name: string; ok: boolean; detail?: string };
const PROVIDER = "demo-account";

export async function testAccountLogin(engine: EngineRefs): Promise<Step[]> {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail = "") => steps.push({ name, ok, ...(detail ? { detail } : {}) });
	const account = () => engine.providers.providers.value.find((provider) => provider.id === PROVIDER);
	let history: number | undefined;
	let phase = "opening the provider editor";
	try {
		click("#settings-toggle");
		await until(() => control("#add-provider"));
		click("#add-provider");
		await pickBuiltin(PROVIDER);
		step("a sign-in-only provider offers no API key field", !control("#provider-key") && !control("#provider-save"));

		phase = "starting the sign-in";
		click("#login-start");
		const code = await until(() => control("#login-code")?.textContent);
		const link = control<HTMLAnchorElement>("#login-open");
		step("the device code and an HTTPS authorization link are shown", code === "DEMO-1234"
			&& link?.protocol === "https:" && link.target === "_blank", `${code} ${link?.href}`);
		step("the provider stays selected during sign-in", control<HTMLElement>("#builtin-provider-chosen")?.dataset.provider === PROVIDER
			&& control<HTMLElement>("#builtin-provider-chosen")?.hidden === false && control<HTMLElement>("#builtin-provider-change")?.hidden !== false);

		phase = "answering the code prompt";
		await until(() => control("#login-answer"));
		input("#login-answer", "demo");
		click("#login-continue");
		await until(() => account()?.auth === "oauth" && control("#login-out"));
		const row = await until(() => control(`#provider-discovered-models [data-model="demo-account"]`));
		step("signing in configures the provider and lists the account's models", account()?.configured === true && !row.querySelector("button"));
		const visible = JSON.stringify([engine.providers.logins.value, engine.providers.providers.value]) + document.body.textContent;
		step("no token reaches the panel", !/demo-(access|refresh)/.test(visible));

		phase = "signing out and cancelling a second sign-in";
		await engine.settings.setDefaultConfiguration({ model: { provider: PROVIDER, modelId: "demo-account" } }, BACKGROUND_CONTEXT);
		history = await createNamedChat(engine, "Account history");
		click("#login-out");
		const select = await until(() => control<HTMLSelectElement>("#provider-replacement"));
		const demo = select.querySelector<HTMLOptionElement>('[data-provider="demo"]')!;
		select.value = demo.value;
		select.dispatchEvent(new Event("change", { bubbles: true }));
		const affected = [...document.querySelectorAll(".provider-usage li")].map((item) => item.textContent);
		step("sign-out lists the default and the history being switched", affected.length === 2 && affected[1]!.includes("Account history"), affected.join(" | "));
		click(".confirm-action");
		await until(() => account()?.auth === null && control("#login-start"));
		const migrated = await engine.providers.providerUsage({ provider: "demo" }, BACKGROUND_CONTEXT);
		step("explicit sign-out migration changes both history and default", engine.settings.defaultModel.value?.provider === "demo" && migrated.chats.some((chat) => chat.versions.some((version) => version.id === history)));
		click("#login-start");
		await until(() => control("#login-cancel"));
		click("#login-cancel");
		await until(() => engine.providers.logins.value.length === 0 && control("#login-start"));
		step("sign-out removes the credential and a cancelled sign-in leaves none", account()?.configured === false);
		click("#provider-back");
		await until(() => control("#settings-back"));
		click("#settings-back");
	} catch (error) {
		step("account sign-in browser flow", false, `${phase}: ${String(error)}; logins=${JSON.stringify(engine.providers.logins.value)}`);
	} finally {
		if (history !== undefined) await engine.chats.deleteChat({ id: history }, BACKGROUND_CONTEXT);
		await engine.providers.providerUsage({ provider: PROVIDER }, BACKGROUND_CONTEXT).then(({ defaultModel, chats }) => engine.providers.removeCredential({
			provider: PROVIDER, expected: { defaultModel, versions: chats.flatMap((chat) => chat.versions) },
		}, BACKGROUND_CONTEXT)).catch(() => null);
		for (let index = 0; index < 3 && document.querySelector(".overlay:not(.leaving)"); index++) {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
	return steps;
}
