import { nextTick } from "vue";
import type { ThinkingLevel } from "../../contracts/providers.ts";
import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import { t } from "../i18n/index.ts";
import type { EngineRefs } from "../session.ts";
import { click, control, input, until } from "./dom.ts";

type Step = { name: string; ok: boolean; detail?: string };
const context = BACKGROUND_CONTEXT;
export async function pickBuiltin(id: string) {
	const option = await until(() => control<HTMLElement>(`#builtin-provider-list [data-provider="${id}"]`));
	option.click();
	await until(() => control<HTMLElement>("#builtin-provider-chosen")?.dataset.provider === id);
}

export async function testModelManagement(engine: EngineRefs, origin: string): Promise<Step[]> {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail = "") => steps.push({ name, ok, ...(detail ? { detail } : {}) });
	let customId: string | undefined;
	let phase = "opening settings";
	try {
		click("#settings-toggle");
		await until(() => control("#add-provider"));
		click("#add-provider");
		await until(() => control("#provider-kind-custom"));
		click("#provider-kind-custom");
		await until(() => control("#provider-name"));
		input("#provider-name", "Local test service");
		input("#provider-base-url", `${origin.replace(/\/+$/, "")}/v1`);
		const api = control<HTMLSelectElement>("#provider-api")!;
		api.value = "openai-completions";
		api.dispatchEvent(new Event("change", { bubbles: true }));
		click("#provider-refresh");
		const failure = await until(() => control('#provider-fetch-status[data-error="true"]'));
		step("provider probe failures localize the HTTP status across the engine link", failure.textContent === t("problem.http", 401), failure.textContent ?? "");
		input("#provider-key", "local-key");
		click("#provider-refresh");
		phase = "probing and selecting custom provider models";
		const reasoningBox = await until(() => control<HTMLInputElement>('#provider-fetch-list [data-model="local-reasoning"] input[type="checkbox"]'));
		const unusedRow = control('#provider-fetch-list [data-model="local-unused"]');
		step("probing shows a selectable checklist without auto-saving the provider", Boolean(unusedRow)
			&& !engine.providers.providers.value.some((provider) => provider.name === "Local test service"));
		reasoningBox.click();
		await until(() => control<HTMLButtonElement>("#provider-import-models")?.disabled === false);
		click("#provider-import-models");
		await until(() => control('#provider-manual-models [data-model="local-reasoning"]') ? true : undefined);
		step("importing adds only the checked model to the draft list", !control('#provider-manual-models [data-model="local-unused"]'));

		click("#provider-save");
		phase = "saving the custom provider";
		const local = await until(() => engine.providers.providers.value.find((item) => item.name === "Local test service" && item.configured));
		customId = local.id;
		step("custom provider saves only the selected visual and reasoning model", local.models.some((model) => model.id === "local-reasoning" && model.vision && model.thinkingLevels.includes("high"))
			&& !local.models.some((model) => model.id === "local-unused"), `${local.models.map((model) => model.id).join(", ")}`);

		click(`.provider[data-provider="${customId}"] .provider-head`);
		await until(() => control("#provider-refresh"));
		click("#provider-refresh");
		phase = "re-probing an existing provider without re-entering the key";
		const alreadyAdded = await until(() => control<HTMLElement>('#provider-fetch-list [data-model="local-reasoning"][data-added="true"]'));
		step("re-probing reuses the stored key and marks already-added models", alreadyAdded.querySelector("input")?.disabled === true
			&& alreadyAdded.querySelector("input")?.checked === true);
		click("#provider-fetch-close");

		phase = "testing Use built-in data on a custom model";
		click("#provider-add-model");
		await until(() => control("#provider-manual-models details:last-child input[placeholder='model-id']"));
		const newModelEditor = control<HTMLDetailsElement>("#provider-manual-models details:last-child")!;
		const newIdInput = newModelEditor.querySelector<HTMLInputElement>('input[placeholder="model-id"]')!;
		newIdInput.value = "custom-sonnet";
		newIdInput.dispatchEvent(new Event("input", { bubbles: true }));
		newModelEditor.querySelector<HTMLButtonElement>(".model-use-builtin")!.click();
		await until(() => newModelEditor.querySelector(".builtin-search"));
		const builtinSearch = newModelEditor.querySelector<HTMLInputElement>(".builtin-search")!;
		builtinSearch.value = "claude-sonnet";
		builtinSearch.dispatchEvent(new Event("input", { bubbles: true }));
		const candidate = await until(() => newModelEditor.querySelector<HTMLButtonElement>('.builtin-candidate-row[data-provider="anthropic"]') ?? newModelEditor.querySelector<HTMLButtonElement>(".builtin-candidate-row"));
		candidate.click();
		const ctxDiff = await until(() => newModelEditor.querySelector('.builtin-diff-row[data-field="contextWindow"]'));
		newModelEditor.querySelector<HTMLButtonElement>(".builtin-apply")!.click();
		await until(() => newModelEditor.querySelector<HTMLInputElement>(".vision-check input")?.checked === true);
		const appliedVision = newModelEditor.querySelector<HTMLInputElement>(".vision-check input")?.checked === true;
		const appliedCtx = Number(newModelEditor.querySelectorAll<HTMLInputElement>('input[type="number"]')[0]?.value);
		step("Use built-in data previews diffs and applies capabilities without changing model ID",
			Boolean(ctxDiff) && newIdInput.value === "custom-sonnet" && appliedVision && appliedCtx >= 200_000,
			`id=${newIdInput.value} ctx=${appliedCtx} vision=${appliedVision}`);
		newModelEditor.querySelector<HTMLButtonElement>(".model-use-builtin")!.click();
		await nextTick();
		step("built-in data can reopen in one click after applying a preset", document.activeElement === newModelEditor.querySelector(".builtin-search"));
		newModelEditor.querySelector<HTMLButtonElement>(".btn.danger")?.click();

		input("#provider-name", "Local edited draft");
		click("#provider-save");
		phase = "saving the edited provider";
		await until(() => engine.providers.providers.value.find((provider) => provider.id === customId)?.name === "Local edited draft");
		step("provider edits persist without re-entering the API key", engine.providers.providers.value.find((provider) => provider.id === customId)?.configured === true);

		click("#new-chat");
		click("#model");
		await until(() => control("#model-menu input"));
		input("#model-menu input", "local-reasoning");
		await until(() => control('#model-menu .menu-item[data-model="local-reasoning"]'));
		click('#model-menu .menu-item[data-model="local-reasoning"]');
		await until(() => !document.querySelector("#model-menu"));
		await until(() => {
			if (!document.querySelector("#thinking-menu")) click("#thinking");
			return document.querySelector("#thinking-menu [data-level]") ?? undefined;
		});
		const effortAlignment = await until(() => {
			const menu = control<HTMLElement>("#thinking-menu")!.getBoundingClientRect();
			const button = document.querySelector<HTMLElement>("#thinking")!.getBoundingClientRect();
			const gap = button.top - menu.bottom;
			return Math.abs(menu.right - button.right) <= 1 && Math.abs(gap - 8) <= 1
				? `menu right=${menu.right}; button right=${button.right}; gap=${gap}` : undefined;
		});
		step("Effort menu aligns with its button", true, effortAlignment);
		click('#thinking-menu [data-level="high"]');
		await until(() => !document.querySelector("#thinking-menu"));
		await until(() => engine.settings.defaultModel.value?.provider === customId && document.querySelector<HTMLElement>("#thinking")?.dataset.level === "high"
			&& document.querySelector("#thinking .model-name")?.textContent === t("thinking.level.high"));
		step("model and thinking selections target the custom provider", true,
			`${JSON.stringify(engine.settings.defaultModel.value)}; ${document.querySelector("#model")?.textContent}; ${document.querySelector("#thinking")?.textContent}`);
		input("#prompt", "local protocol check");
		await until(() => document.querySelector<HTMLButtonElement>("#send")?.disabled === false);
		click("#send");
		phase = "sending a high-thinking request to the custom provider";
		const answer = await until(() => {
			if (document.body.dataset.busy !== "false") return undefined;
			const messages = [...document.querySelectorAll(".msg.assistant")];
			return messages.at(-1)?.textContent?.includes("reasoning=high") ? messages.at(-1)?.textContent : undefined;
		}, 30_000);
		step("custom OpenAI-compatible chat receives the selected thinking level", answer?.includes("model=local-reasoning") === true, answer?.slice(-160));

		phase = "changing the default independently of the open chat";
		const chatLabel = control("#model .model-name")?.textContent;
		click("#model");
		(await until(() => control("#manage-providers"))).click();
		(await until(() => control("#default-model"))).click();
		(await until(() => control('#model-menu [data-provider="demo"]'))).click();
		await until(() => engine.settings.defaultModel.value?.provider === "demo" && control("#default-model")?.textContent.includes("Demo"));
		step("the settings picker only changes the default, not the chat or its effort", control("#model .model-name")?.textContent === chatLabel
			&& control("#thinking")?.dataset.level === "high" && !control("#model-menu"));
		click("#default-model");
		(await until(() => control('#model-menu [data-model="local-reasoning"]'))).click();
		await until(() => engine.settings.defaultModel.value?.provider === customId && !control("#model-menu"));
		click("#settings-back");
		await until(() => !control("#settings"));

		phase = "reviewing a draft removal of a model in use across versions";
		click('.msg.user [data-action="edit"]');
		await until(() => control(".user-edit-text"));
		input(".user-edit-text", "local protocol check version two");
		click(".user-edit-send");
		await until(() => control(".version-switch")?.textContent === "2/2" && document.body.dataset.busy === "false" && control(".msg.assistant"));
		input("#prompt", "Keep this draft");
		click("#settings-toggle");
		(await until(() => control(`.provider[data-provider="${customId}"] .provider-head`))).click();
		await until(() => control('#provider-manual-models [data-model="local-reasoning"]'));
		click("#provider-manual-models .btn.danger");
		click("#provider-save");
		const impact = await until(() => control(".confirm-dialog .provider-usage"));
		const affected = [...impact.querySelectorAll("li")].map((item) => item.textContent);
		step("saving a removed in-use model lists the default and one entry for both chat versions", affected.length === 2
			&& affected[0] === `${t("settings.defaultModel")} · local-reasoning` && affected[1]!.endsWith("· local-reasoning")
			&& !!control(".confirm-dialog")?.textContent.includes(t("settings.removedModels", "local-reasoning")), affected.join(" | "));
		click(".confirm-cancel");
		await until(() => !control(".confirm-dialog"));
		step("cancelling keeps the local removal without modifying the saved provider", !control("#provider-manual-models details")
			&& engine.providers.providers.value.find((item) => item.id === customId)?.models[0]?.id === "local-reasoning" && engine.settings.defaultModel.value?.provider === customId);

		phase = "deleting without migration and recovering the existing chat";
		click("#provider-delete");
		const replacement = await until(() => control<HTMLSelectElement>("#provider-replacement"));
		step("deletion lists what is in use and defaults to no migration", replacement.selectedIndex === 0
			&& !replacement.querySelector(`[data-provider="${customId}"]`) && document.querySelectorAll(".provider-usage li").length === 2);
		click(".confirm-action");
		await until(() => !engine.providers.providers.value.some((provider) => provider.id === customId) && control("#settings-back"));
		await until(() => engine.settings.defaultModel.value === null && control("#default-model-value")?.textContent === t("settings.defaultUnset"));
		click("#default-model");
		await until(() => control("#model-menu [role=option]"));
		step("a cleared default does not mark the available fallback as selected", !control('#model-menu [aria-selected="true"]'));
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		click("#settings-back");
		await until(() => engine.settings.defaultModel.value === null && control("#model-warning button"));
		step("a disconnected chat names its unavailable model and blocks sending", Boolean(control("#model-warning")?.textContent?.includes("local-reasoning"))
			&& control<HTMLButtonElement>("#send")?.disabled === true);
		click("#model-warning button");
		await until(() => control("#model-menu input"));
		input("#model-menu input", "demo");
		await until(() => control('#model-menu .menu-item[data-provider="demo"]'));
		click('#model-menu .menu-item[data-provider="demo"]');
		const demo = engine.providers.providers.value.find((provider) => provider.id === "demo")!.models[0]!;
		await until(() => document.querySelector("#model .model-name")?.textContent === demo.name);
		step("choosing a replacement restores sending without changing the new-chat default", engine.settings.defaultModel.value === null
			&& !control("#model-warning") && control<HTMLButtonElement>("#send")?.disabled === false && control<HTMLTextAreaElement>("#prompt")?.value === "Keep this draft");
		input("#prompt", "");
		await engine.settings.setDefaultConfiguration({ model: { provider: "demo", modelId: demo.id }, thinkingLevel: "off" }, context);
	} catch (error) {
		const diagnostic = phase === "saving the edited provider"
			? `; name=${document.querySelector<HTMLInputElement>("#provider-name")?.value}; disabled=${document.querySelector<HTMLButtonElement>("#provider-save")?.disabled}; busy=${document.querySelector<HTMLButtonElement>("#provider-save")?.getAttribute("aria-busy")}; toasts=${[...document.querySelectorAll(".toast")].map((node) => node.textContent).join(" | ")}; providers=${engine.providers.providers.value.filter((provider) => provider.kind === "custom").map((provider) => `${provider.name}:${provider.discoveryFailed}`).join(" | ")}`
			: "";
		const conversation = phase === "sending a high-thinking request to the custom provider"
			? `; default=${JSON.stringify(engine.settings.defaultModel.value)}; model=${document.querySelector("#model")?.textContent}; thinking=${document.querySelector("#thinking")?.textContent}; toasts=${[...document.querySelectorAll(".toast")].map((node) => node.textContent).join(" | ")}; assistant=${[...document.querySelectorAll(".msg.assistant")].at(-1)?.textContent}`
			: "";
		step("model management browser flow", false, `${phase}: ${String(error)}${diagnostic}${conversation}`);
	} finally {
		const demo = engine.providers.providers.value.find((provider) => provider.id === "demo")?.models[0];
		if (demo) await engine.settings.setDefaultConfiguration({ model: { provider: "demo", modelId: demo.id }, thinkingLevel: "off" as ThinkingLevel }, context).catch(() => null);
		for (let index = 0; index < 3 && document.querySelector(".overlay:not(.leaving)"); index++) {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
	return steps;
}
