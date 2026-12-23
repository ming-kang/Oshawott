import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import { t } from "../i18n/index.ts";
import type { EngineRefs } from "../session.ts";
import { createNamedChat, newChat } from "./chats.ts";
import { click, input as setInput, until } from "./dom.ts";
import { testAccountLogin } from "./login.ts";
import { pickBuiltin, testModelManagement } from "./models.ts";
import { testFirstConnection, testVueComponents } from "./vue.tsx";
import { h } from "../ui.ts";

type Step = { name: string; ok: boolean; detail?: string };

export async function testPanel(engine: EngineRefs, origin?: string) {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail?: string) => steps.push({ name, ok, detail });
	const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

	const discard = async (accept = false) => {
		const dialog = await until(() => document.querySelector<HTMLDialogElement>(".confirm-dialog[open]"));
		if (dialog.querySelector(".confirm-action")?.textContent !== t("discard.action")) throw new Error("Expected discard confirmation");
		click(accept ? ".confirm-action" : ".confirm-cancel");
		await until(() => !dialog.isConnected);
	};

	click("#settings-toggle");
	await until(() => document.activeElement?.id === "settings-back");
	step("settings opens as a named modal and receives focus", document.querySelector("#settings")?.getAttribute("aria-modal") === "true" && document.activeElement?.id === "settings-back" && document.querySelector("#settings-back")?.hasAttribute("aria-label") === true);
	const savedRows = [...document.querySelectorAll<HTMLElement>(".provider[data-provider]")];
	step("settings lists only saved providers as text rows", savedRows.length > 0 && savedRows.every((row) => {
		const provider = engine.providers.providers.value.find((item) => item.id === row.dataset.provider);
		return (provider?.kind === "custom" || provider?.configured === true) && !row.querySelector(".provider-mark");
	}), savedRows.map((row) => row.dataset.provider).join(", "));
	click("#add-provider");
	await until(() => document.activeElement?.id === "builtin-provider-search");
	const options = () => [...document.querySelectorAll<HTMLElement>("#builtin-provider-list [data-provider]")].map((option) => option.dataset.provider);
	const providerSearch = document.querySelector<HTMLInputElement>("#builtin-provider-search")!;
	step("a built-in provider must be chosen before its key field or Save appear", options().length > 1
		&& !document.querySelector("#provider-key") && !document.querySelector("#provider-save"));
	providerSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
	providerSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
	await until(() => document.querySelector<HTMLElement>("#builtin-provider-list .provider-option.active")?.dataset.provider === options().at(-1));
	const endProvider = document.querySelector<HTMLElement>("#builtin-provider-list .provider-option.active")!;
	const endVisible = endProvider.getBoundingClientRect().bottom <= endProvider.parentElement!.getBoundingClientRect().bottom + 1;
	providerSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
	await until(() => document.querySelector<HTMLElement>("#builtin-provider-list .provider-option.active")?.dataset.provider === options()[0]);
	const homeProvider = document.querySelector<HTMLElement>("#builtin-provider-list .provider-option.active")?.dataset.provider;
	step("provider search keeps focus through IME Enter and scrolls to End and Home",
		document.activeElement === providerSearch && endVisible && endProvider.dataset.provider === options().at(-1) && homeProvider === options()[0]);
	providerSearch.value = "groq";
	providerSearch.dispatchEvent(new Event("input", { bubbles: true }));
	await until(() => options().length === 1 && options()[0] === "groq");
	step("the built-in provider search filters by name", options().includes("groq") && !options().includes("anthropic"), options().join(","));
	providerSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await until(() => options().length > 1);
	step("Escape clears the provider filter before leaving the editor", !providerSearch.value && providerSearch.isConnected);
	await pickBuiltin("groq");
	step("the built-in provider list reveals additional Pi-AI providers", document.querySelector("#builtin-provider-chosen .provider-name")?.textContent === "Groq"
		&& !document.querySelector(".provider-picker") && !document.querySelector('.provider[data-provider="groq"]'));
	click("#provider-kind-custom");
	await until(() => document.querySelector("#provider-name"));
	setInput("#provider-key", "unsaved-key");
	escape();
	await discard();
	step("cancelling Escape preserves an unsaved key", document.querySelector<HTMLInputElement>("#provider-key")?.value === "unsaved-key");
	setInput("#provider-key", "");
	click("#provider-add-model");
	click("#provider-back");
	await discard();
	step("back protects model changes alone", !!document.querySelector(".model-editor"));
	click("#provider-kind-builtin");
	await discard(true);
	await until(() => document.querySelector("#builtin-provider-change"));
	click("#builtin-provider-change");
	await pickBuiltin("anthropic");
	const input = document.querySelector<HTMLInputElement>("#provider-key")!;
	input.value = "panel-smoke-key";
	input.dispatchEvent(new Event("input", { bubbles: true }));
	click("#provider-save");
	await until(() => {
		const row = document.querySelector('.provider[data-provider="anthropic"]');
		return engine.providers.providers.value.find((item) => item.id === "anthropic")?.configured && row && !row.querySelector(".pill");
	});
	step("saving a built-in provider adds a configured text row", !document.querySelector('.provider[data-provider="anthropic"] .provider-mark'));
	click('.provider[data-provider="anthropic"] .provider-head');
	await until(() => document.querySelector("#provider-delete"));
	step("settings refresh after saving a key without exposing it", document.querySelector<HTMLInputElement>("#provider-key")?.value === "");
	click("#provider-delete");
	const removeKey = await until(() => document.querySelector<HTMLButtonElement>(".confirm-action:not(:disabled)"));
	step("an unused key shows no migration choice", !document.querySelector(".provider-usage") && !document.querySelector("#provider-replacement"));
	removeKey.click();
	await until(() => engine.providers.providers.value.find((provider) => provider.id === "anthropic")?.configured === false
		&& !document.querySelector('.provider[data-provider="anthropic"]'));
	step("removing a built-in key hides its row", true);
	const defaultDelivery = engine.settings.busyMode.value === "steer" && document.querySelector('#settings-delivery [data-value="steer"]')?.getAttribute("aria-checked") === "true";
	click('#settings-delivery [data-value="followUp"]');
	await until(() => engine.settings.busyMode.value === "followUp");
	step("delivery defaults to Steer and Settings updates the busy-mode preference", defaultDelivery && document.querySelector('#settings-delivery [data-value="followUp"]')?.getAttribute("aria-checked") === "true");
	click('#settings-delivery [data-value="steer"]');
	await until(() => engine.settings.busyMode.value === "steer");
	const defaultTitlePreference = engine.settings.preferences.value.autoTitle === false && !document.querySelector<HTMLInputElement>("#settings-autoTitle")?.checked;
	click("#settings-autoTitle");
	await until(() => engine.settings.preferences.value.autoTitle && document.querySelector<HTMLInputElement>("#settings-autoTitle")?.checked === true);
	click("#settings-autoTitle");
	await until(() => !engine.settings.preferences.value.autoTitle);
	click("#settings-autoCompaction");
	await until(() => !engine.settings.preferences.value.autoCompaction);
	click("#settings-autoRetry");
	await until(() => !engine.settings.preferences.value.autoRetry);
	click("#settings-autoCompaction");
	await until(() => engine.settings.preferences.value.autoCompaction);
	click("#settings-autoRetry");
	await until(() => engine.settings.preferences.value.autoRetry);
	step("conversation preferences default safely and round-trip through native checkboxes", defaultTitlePreference && engine.settings.preferences.value.autoCompaction && engine.settings.preferences.value.autoRetry);
	const defaultConfirm = !engine.settings.preferences.value.confirmActions && !document.querySelector<HTMLInputElement>("#settings-confirmActions")?.checked;
	click("#settings-confirmActions");
	await until(() => engine.settings.preferences.value.confirmActions && document.querySelector<HTMLInputElement>("#settings-confirmActions")?.checked === true);
	click("#settings-confirmActions");
	await until(() => !engine.settings.preferences.value.confirmActions);
	step("asking before page actions is off by default and round-trips through its checkbox", defaultConfirm);
	const originalInstructions = engine.settings.instructions.value;
	const instructions = document.querySelector<HTMLTextAreaElement>("#settings-instructions")!;
	const details = document.querySelector<HTMLDetailsElement>("#settings-instructions-details")!;
	step("global instructions start collapsed and open with the saved text", !details.open && details.contains(instructions)
		&& instructions.value === originalInstructions);
	details.open = true;
	instructions.value = "Panel smoke unsaved instructions";
	instructions.dispatchEvent(new Event("input", { bubbles: true }));
	await engine.settings.setInstructions({ instructions: "Other panel instructions" }, BACKGROUND_CONTEXT);
	await until(() => document.querySelector<HTMLElement>("#settings-instructions-status")?.hidden === false);
	step("external instructions changes preserve unsaved edits and offer an accessible reload", instructions.value === "Panel smoke unsaved instructions"
		&& document.querySelector("#settings-instructions-status")?.getAttribute("role") === "status"
		&& document.querySelector("#settings-instructions-status")?.textContent?.includes(t("settings.instructionsChangedElsewhere")) === true);
	click(".sheet-overlay:not(.leaving) .backdrop");
	await discard();
	click("#add-provider");
	await discard();
	click('#settings-language [aria-checked="false"]');
	await discard();
	step("opening a provider or changing language protects local instructions", instructions.isConnected && instructions.value === "Panel smoke unsaved instructions");
	click("#instructions-load-latest");
	await discard(true);
	await until(() => instructions.value === "Other panel instructions" && !document.querySelector("#settings-instructions-status"));
	step("loading the latest instructions explicitly discards the local draft", instructions.value === "Other panel instructions" && !document.querySelector("#settings-instructions-status"));
	const saveInstructions = document.querySelector<HTMLButtonElement>("#instructions-save")!;
	const cleanSave = saveInstructions.disabled;
	instructions.value = "Panel smoke instructions";
	instructions.dispatchEvent(new Event("input", { bubbles: true }));
	await until(() => !saveInstructions.disabled);
	step("only changed instructions can be saved", cleanSave);
	saveInstructions.click();
	await until(() => engine.settings.instructions.value === "Panel smoke instructions" && !instructions.disabled && saveInstructions.disabled);
	setInput("#settings-instructions", "Keep my draft");
	click("#instructions-restore");
	(await until(() => document.querySelector<HTMLButtonElement>(".confirm-cancel"))).click();
	await until(() => document.activeElement?.id === "instructions-restore");
	step("cancelling restore preserves both the saved instructions and unsaved draft",
		engine.settings.instructions.value === "Panel smoke instructions" && instructions.value === "Keep my draft");
	click("#instructions-restore");
	(await until(() => document.querySelector<HTMLButtonElement>(".confirm-action"))).click();
	await until(() => engine.settings.instructions.value === originalInstructions && instructions.value === originalInstructions);
	step("global instructions save and restore without clobbering their editor", true);
	instructions.value = " \n\t ";
	instructions.dispatchEvent(new Event("input", { bubbles: true }));
	await until(() => !saveInstructions.disabled);
	saveInstructions.click();
	await until(() => engine.settings.instructions.value === originalInstructions && instructions.value === originalInstructions && !instructions.disabled);
	step("whitespace-only instructions saves settle to the built-in text", true);
	const theme = document.documentElement.dataset.theme ?? "system";
	click('#settings [data-value="dark"]');
	await until(() => document.documentElement.dataset.theme === "dark" && document.querySelector('#settings [data-value="dark"]')?.getAttribute("aria-checked") === "true");
	step("appearance stays owned by Settings", document.documentElement.dataset.theme === "dark" && document.querySelector('#settings [data-value="dark"]')?.getAttribute("aria-checked") === "true");
	document.querySelector('#settings [data-value="dark"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
	await until(() => document.documentElement.dataset.theme === "system" && document.querySelector('#settings [data-value="system"]')?.getAttribute("aria-checked") === "true");
	step("appearance radios support arrow keys and roving focus", document.documentElement.dataset.theme === "system" && (document.activeElement as HTMLElement)?.dataset.value === "system" && document.querySelector('#settings [data-value="system"]')?.getAttribute("aria-checked") === "true");
	click(`#settings [data-value="${theme}"]`);
	const languages = [...document.querySelectorAll<HTMLElement>("#settings-language [data-value]")];
	step("settings offers system language, Chinese and English with the current preference selected", languages.map((item) => item.dataset.value).join(",") === "system,zh-CN,en"
		&& languages.slice(1).map((item) => item.textContent).join(",") === "中文,English"
		&& languages.filter((item) => item.getAttribute("aria-checked") === "true").length === 1);
	click("#settings-back");
	await until(() => !document.querySelector("#settings"));

	step("the composer has no delivery toggle", !document.querySelector("#send-mode"));

	const barRect = document.querySelector(".topbar")!.getBoundingClientRect();
	const tabsRect = document.querySelector(".view-tabs")!.getBoundingClientRect();
	const historyRect = document.querySelector("#chats-toggle")!.getBoundingClientRect();
	const settingsRect = document.querySelector("#settings-toggle")!.getBoundingClientRect();
	step("topbar centers view tabs between chats and settings without overlap",
		Math.abs((tabsRect.left + tabsRect.right) - (barRect.left + barRect.right)) <= 2
		&& historyRect.right <= tabsRect.left && tabsRect.right <= settingsRect.left
		&& document.querySelector(".topbar")!.scrollWidth <= document.querySelector(".topbar")!.clientWidth,
		JSON.stringify({ bar: barRect.width, tabs: [tabsRect.left, tabsRect.right], history: historyRect.right, settings: settingsRect.left }));
	click("#workspace-tab");
	await until(() => document.body.dataset.view === "workspace" || undefined);
	step("view tabs switch views without opening the chat menu", document.body.dataset.view === "workspace"
		&& !document.querySelector("#chat-menu") && document.querySelector('#workspace-tab')?.getAttribute("aria-selected") === "true");
	click("#chat-tab");
	await until(() => document.body.dataset.view === "chat" || undefined);

	const escapeOn = (target: Element) => target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	click("#chats-toggle");
	await until(() => document.querySelector("#chat-menu")?.contains(document.activeElement) || undefined);
	const menuEl = document.querySelector<HTMLElement>("#chat-menu")!;
	const menuRect = menuEl.getBoundingClientRect();
	const toggleRect = document.querySelector("#chats-toggle")!.getBoundingClientRect();
	step("chat history opens as a non-modal popover menu with search focused and inside the viewport",
		menuEl.classList.contains("popover") && menuEl.getAttribute("aria-modal") === null
		&& document.activeElement?.id === "chat-search" && menuEl.querySelector('[role="listbox"]') !== null
		&& menuRect.top >= toggleRect.bottom && menuRect.left >= 0 && menuRect.right <= innerWidth && menuRect.bottom <= innerHeight
		&& menuEl.scrollWidth <= menuEl.clientWidth
		&& document.querySelector("#chats-toggle")?.getAttribute("aria-expanded") === "true",
		JSON.stringify(menuRect));

	const searchInput = () => document.querySelector<HTMLInputElement>("#chat-search")!;
	searchInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
	await until(() => searchInput().getAttribute("aria-activedescendant") === "chat-option-0" || undefined);
	searchInput().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
	await until(() => searchInput().getAttribute("aria-activedescendant") === "chat-option-1" && document.querySelector(".chat-select.active")?.id === "chat-option-1" || undefined);
	step("arrow keys move the highlight from new chat onto chats without moving search focus", document.activeElement === searchInput());

	setInput("#chat-search", "missing-" + crypto.randomUUID());
	await until(() => document.querySelector("#chat-menu .list-empty[role=status]") || undefined);
	escapeOn(searchInput());
	await until(() => searchInput().value === "" && !document.querySelector("#chat-menu .list-empty") && Boolean(document.querySelector(".chat-select")) || undefined);
	step("first Escape clears the search filter without closing the menu", Boolean(document.querySelector("#chat-menu")) && document.activeElement === searchInput());

	escapeOn(searchInput());
	await until(() => !document.querySelector("#chat-menu") || undefined);
	step("second Escape closes the menu and returns focus to its trigger", document.activeElement?.id === "chats-toggle");

	click("#chats-toggle");
	await until(() => document.querySelector("#chat-menu") || undefined);
	click("#chats-toggle");
	await until(() => !document.querySelector("#chat-menu") || undefined);
	step("clicking the history trigger again closes the menu", document.activeElement?.id === "chats-toggle");

	click("#chats-toggle");
	await until(() => document.querySelector(".chat-item .chat-select") || undefined);
	await Promise.all(document.querySelector("#chat-menu")!.getAnimations({ subtree: true })
		.filter((animation) => animation.effect?.getTiming().iterations !== Infinity).map((animation) => animation.finished));
	const firstItem = document.querySelector<HTMLElement>(".chat-item")!;
	const idleSelect = firstItem.querySelector(".chat-select")!.getBoundingClientRect();
	firstItem.querySelector<HTMLButtonElement>('[data-action="more"]')!.click();
	await until(() => firstItem.querySelector(".chat-inline-actions") || undefined);
	const openSelect = firstItem.querySelector(".chat-select")!.getBoundingClientRect();
	step("a chat's inline actions expand in place without moving its title or opening another overlay",
		idleSelect.left === openSelect.left && idleSelect.top === openSelect.top && idleSelect.width === openSelect.width
		&& !document.querySelector(".action-menu") && Boolean(document.querySelector("#chat-menu"))
		&& document.querySelectorAll("#chat-menu .chat-inline-actions").length === 1);
	const openRowActions = async (id: number | undefined) => {
		const row = `.chat-item[data-id="${id}"]`;
		await until(() => document.querySelector(`${row} [data-action="more"]`) || undefined);
		if (!document.querySelector(`${row} .chat-inline-actions`)) click(`${row} [data-action="more"]`);
		await until(() => document.querySelector(`${row} .chat-inline-actions [data-action='rename']`) || undefined);
	};
	const renamedId = engine.chats.chats.value[0]?.id;
	const originalTitle = engine.chats.chats.value[0]?.title ?? "";
	const renamedRow = document.querySelector(`.chat-item[data-id="${renamedId}"]`);
	await openRowActions(renamedId);
	click(`.chat-item[data-id="${renamedId}"] .chat-inline-actions [data-action="rename"]`);
	await until(() => document.querySelector(`.chat-item[data-id="${renamedId}"] .rename-input`) || undefined);
	const rename = document.querySelector<HTMLInputElement>(`.chat-item[data-id="${renamedId}"] .rename-input`)!;
	rename.value = "Panel smoke title";
	rename.dispatchEvent(new Event("input", { bubbles: true }));
	rename.focus();
	rename.setSelectionRange(6, 11);
	const resetId = await createNamedChat(engine, "Panel smoke reset");
	await until(() => document.querySelector(`.chat-item[data-id="${resetId}"] [data-action="more"]`) !== null || undefined);
	const realNow = Date.now;
	Date.now = () => realNow() + 2 * 86_400_000;
	let regrouped = false;
	try {
		await engine.chats.renameChat({ id: resetId, title: "Panel smoke reset updated" }, BACKGROUND_CONTEXT);
		await until(() => document.querySelector(`.chat-item[data-id="${resetId}"] .chat-title`)?.textContent === "Panel smoke reset updated" || undefined);
		regrouped = document.querySelector("#chat-menu .chat-group-head")?.textContent === t("chat.group.week");
	} finally { Date.now = realNow; }
	step("live chat updates preserve row identity, rename drafts and the caret across day groups", regrouped && document.querySelector(`.chat-item[data-id="${renamedId}"]`) === renamedRow
		&& document.querySelector(".rename-input") === rename && rename.value === "Panel smoke title"
		&& document.activeElement === rename && rename.selectionStart === 6 && rename.selectionEnd === 11);
	click(`.chat-item[data-id="${renamedId}"] [data-action="save"]`);
	await until(() => engine.chats.chats.value.find((chat) => chat.id === renamedId)?.title === "Panel smoke title" && !document.querySelector(".rename-input") && document.activeElement === searchInput() || undefined);
	await engine.chats.renameChat({ id: renamedId!, title: originalTitle }, BACKGROUND_CONTEXT);
	step("chat titles can be edited inline without closing the menu", Boolean(document.querySelector("#chat-menu")) && document.activeElement === searchInput());
	await openRowActions(resetId);
	click(`.chat-item[data-id="${resetId}"] .chat-inline-actions [data-action="reset"]`);
	const confirmReset = await until(() => document.querySelector<HTMLButtonElement>(".confirm-action") || undefined);
	const requiresConfirm = document.activeElement?.matches(".confirm-cancel") === true
		&& document.querySelector("#confirm-subject")?.textContent === t("chat.resetTitle", "Panel smoke reset updated")
		&& Boolean(document.querySelector("#chat-menu"));
	confirmReset.click();
	await until(() => !document.querySelector(".confirm-dialog") && !document.querySelector(".chat-inline-actions") && document.activeElement === searchInput() || undefined);
	step("reset requires confirmation above the open menu and restores search focus on completion", requiresConfirm
		&& engine.chats.chats.value.some((chat) => chat.id === resetId));
	await openRowActions(resetId);
	click(`.chat-item[data-id="${resetId}"] .chat-inline-actions [data-action="rename"]`);
	await until(() => document.querySelector(".rename-input") || undefined);
	await engine.chats.deleteChat({ id: resetId }, BACKGROUND_CONTEXT);
	await until(() => !document.querySelector(`.chat-item[data-id="${resetId}"]`) && !document.querySelector(".rename-input") && document.activeElement === searchInput() || undefined);
	step("a renamed chat removed elsewhere drops its draft and focuses search", Boolean(document.querySelector("#chat-menu")));
	const moreBtn = document.querySelector<HTMLButtonElement>('.chat-item [data-action="more"]')!;
	moreBtn.click();
	await until(() => document.querySelector(".chat-inline-actions") || undefined);
	moreBtn.focus();
	escapeOn(moreBtn);
	await until(() => !document.querySelector(".chat-inline-actions") && document.activeElement === searchInput() || undefined);
	step("Escape collapses inline actions without closing the menu", Boolean(document.querySelector("#chat-menu")) && document.activeElement === searchInput());
	escape();
	await until(() => !document.querySelector("#chat-menu") || undefined);

	click("#model");
	await until(() => document.querySelector("#model-menu"));
	const modelAlignment = await until(() => {
		const menu = document.querySelector("#model-menu")!.getBoundingClientRect();
		const button = document.querySelector("#model")!.getBoundingClientRect();
		const inside = menu.left >= 0 && menu.right <= innerWidth && menu.top >= 0 && menu.bottom <= innerHeight;
		return Math.abs(menu.left - button.left) <= 1 && Math.abs(button.top - menu.bottom - 8) <= 1 && inside
			? `menu left=${menu.left}; button left=${button.left}; gap=${button.top - menu.bottom}` : undefined;
	});
	step("the model menu hugs its button and stays inside the viewport", true, modelAlignment);
	const search = document.querySelector<HTMLInputElement>("#model-menu input")!;
	search.value = "demo";
	search.dispatchEvent(new Event("input"));
	await until(() => {
		const items = [...document.querySelectorAll<HTMLElement>("#model-menu .menu-item")];
		return items.length > 0 && items.every((item) => item.dataset.provider === "demo");
	});
	const choices = [...document.querySelectorAll<HTMLElement>("#model-menu .menu-item")];
	step("model menu filters the shared provider state", choices.length > 0 && choices.every((item) => item.dataset.provider === "demo"));
	step("model combobox exposes its active option", choices.every((item) => item.tabIndex === -1) && search.getAttribute("aria-activedescendant") === choices.find((item) => item.classList.contains("active"))?.id);
	search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
	await until(() => !document.querySelector("#model-menu"));
	click("#model");
	await until(() => document.querySelector("#model-menu"));
	click("#settings-toggle");
	await until(() => document.querySelector("#settings"));
	step("opening a sheet replaces the model menu", !document.querySelector("#model-menu") && document.querySelectorAll(".overlay:not(.leaving)").length === 1);
	escape();
	await until(() => !document.querySelector(".overlay:not(.leaving)"));
	step("Escape restores the active overlay's trigger focus", document.activeElement?.id === "settings-toggle" && !document.querySelector(".overlay:not(.leaving)"),
		JSON.stringify({ active: document.activeElement?.id, overlays: document.querySelectorAll(".overlay:not(.leaving)").length }));
	await until(() => !document.querySelector("#settings"));

	const modelIcon = document.querySelector("#model svg");
	const sendIcon = document.querySelector("#send svg");
	const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
	const originalPrompt = prompt.value;
	for (const value of ["first", "second", originalPrompt]) {
		prompt.value = value;
		prompt.dispatchEvent(new Event("input"));
	}
	step("unchanged composer presentation keeps its button subtrees", Boolean(modelIcon && sendIcon) && document.querySelector("#model svg") === modelIcon && document.querySelector("#send svg") === sendIcon);

	click("#chats-toggle");
	const currentRow = await until(() => document.querySelector<HTMLElement>('.chat-item[data-current="true"]'));
	const parentTitle = currentRow.querySelector(".chat-title")?.textContent ?? "";
	escape();
	await until(() => !document.querySelector("#chat-menu") && document.activeElement?.id === "chats-toggle" || undefined);
	const versionCount = () => engine.chats.chats.value.flatMap((chat) => chat.versions).length;
	const versionsBefore = versionCount();
	const userRows = await until(() => {
		const rows = [...document.querySelectorAll<HTMLElement>(".msg.user")];
		return rows.some((row) => row.querySelector('[data-action="edit"]')) ? rows : undefined;
	});
	const original = userRows[0]!.querySelector(".user-text")?.textContent;
	userRows[0]!.querySelector<HTMLElement>('[data-action="edit"]')!.click();
	await until(() => document.querySelector(".user-edit-text"));
	setInput(".user-edit-text", "Do not send");
	click(".user-edit-cancel");
	await discard(true);
	step("discarding a message edit restores the original without sending", userRows[0]!.querySelector(".user-text")?.textContent === original
		&& document.activeElement === userRows[0]!.querySelector('[data-action="edit"]') && versionCount() === versionsBefore);
	userRows[0]!.querySelector<HTMLElement>('[data-action="edit"]')!.click();
	const newEdit = await until(() => document.querySelector<HTMLTextAreaElement>(".user-edit-text"));
	newEdit.value = "Edited by the panel smoke";
	newEdit.dispatchEvent(new Event("input", { bubbles: true }));
	newEdit.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await discard();
	await newChat();
	await discard();
	escape();
	await until(() => !document.querySelector("#chat-menu"));
	step("cancelling discard keeps inline edits without a sheet", newEdit.isConnected && newEdit.value === "Edited by the panel smoke");
	click(".user-edit-send");
	const edited = await until(() => versionCount() === versionsBefore + 1
		&& engine.chats.chats.value.find((chat) => chat.title === parentTitle && chat.versions.length === 2 && chat.current === chat.versions[1]!.id), 20_000);
	const [originalVersion, editedVersion] = edited.versions;
	const showsVersion = (id: number) => engine.chats.chats.value.find((chat) => chat.id === edited.id)?.current === id;
	const editedTexts = await until(() => {
		const texts = [...document.querySelectorAll<HTMLElement>(".msg.user .user-text")].map((item) => item.textContent);
		return texts.length === 1 && texts[0] === "Edited by the panel smoke" ? texts : undefined;
	}, 20_000);
	step("editing a user message opens a new version and keeps the original",
		edited.title === parentTitle && editedTexts !== undefined
			&& editedVersion!.fork?.parent === originalVersion!.id,
		JSON.stringify(engine.chats.chats.value.map((chat) => chat.title)));

	click("#chats-toggle");
	const rowSelect = () => document.querySelector<HTMLButtonElement>(`.chat-item[data-id="${edited.id}"] [data-action="select"]`);
	await until(() => rowSelect() || undefined);
	rowSelect()!.focus();
	rowSelect()!.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
	await until(() => document.querySelector(".rename-input") || undefined);
	setInput(".rename-input", "Discard title");
	document.querySelector<HTMLInputElement>(".rename-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await until(() => !document.querySelector(".rename-input") && document.activeElement?.id === "chat-search" || undefined);
	step("Escape cancels a menu rename and returns focus to search", Boolean(document.querySelector("#chat-menu")) && document.activeElement?.id === "chat-search");
	await openRowActions(edited.id);
	click(`.chat-item[data-id="${edited.id}"] .chat-inline-actions [data-action="rename"]`);
	await until(() => document.querySelector(".rename-input") || undefined);
	const sharedTitle = "Shared title " + "long".repeat(80);
	setInput(".rename-input", sharedTitle);
	click(`.chat-item[data-id="${edited.id}"] [data-action="save"]`);
	await until(() => engine.chats.chats.value.find((chat) => chat.id === edited.id)?.title === sharedTitle
		&& !document.querySelector(".rename-input") && document.activeElement?.id === "chat-search" || undefined);
	step("inline menu rename updates the chat without overflowing", rowSelect()?.querySelector(".chat-title")?.textContent === sharedTitle
		&& document.querySelector("#chat-menu")!.scrollWidth <= document.querySelector("#chat-menu")!.clientWidth);
	await engine.chats.renameChat({ id: edited.id, title: parentTitle }, BACKGROUND_CONTEXT);
	await until(() => rowSelect()?.querySelector(".chat-title")?.textContent === parentTitle || undefined);
	escape();
	await until(() => !document.querySelector("#chat-menu") || undefined);

	setInput("#prompt", "Draft for the edit");
	const previous = document.querySelector<HTMLButtonElement>('[data-action="previous-version"]')!;
	previous.focus();
	previous.click();
	await until(() => showsVersion(originalVersion!.id)
		&& document.querySelector(".version-switch")?.textContent === "1/2");
	step("previous version restores the original message and its own composer",
		document.querySelector(".msg.user .user-text")?.textContent === original && prompt.value === originalPrompt
			&& !!document.querySelector('[data-action="previous-version"]:disabled')
			&& document.activeElement === document.querySelector('[data-action="next-version"]'));
	click('[data-action="next-version"]');
	await until(() => showsVersion(editedVersion!.id)
		&& document.querySelector(".version-switch")?.textContent === "2/2");
	step("next version restores the edit and its draft", prompt.value === "Draft for the edit"
		&& !!document.querySelector('[data-action="next-version"]:disabled'));
	setInput("#prompt", "");
	click("#chats-toggle");
	await until(() => document.querySelector(`.chat-item[data-id="${edited.id}"][data-current]`) || undefined);
	step("both versions share one menu row with the original title",
		[...document.querySelectorAll(".chat-title")].filter((item) => item.textContent === parentTitle).length === 1);
	await openRowActions(edited.id);
	click(`.chat-item[data-id="${edited.id}"] .chat-inline-actions [data-action="remove"]`);
	const deletion = await until(() => document.querySelector<HTMLDialogElement>(".confirm-dialog[open]") || undefined);
	const wholeChat = deletion.querySelector("#confirm-subject")?.textContent === t("deleteTitle", parentTitle)
		&& deletion.querySelector(".confirm-action")?.textContent === t("delete");
	deletion.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
	deletion.click();
	await until(() => !document.querySelector(".confirm-dialog") && document.activeElement?.id === "chat-search" || undefined);
	step("dismissing whole-chat deletion keeps both versions and the menu open", wholeChat
		&& engine.chats.chats.value.find((chat) => chat.id === edited.id)?.versions.length === 2
		&& document.activeElement?.id === "chat-search" && !!document.querySelector("#chat-menu"));
	escape();
	await until(() => !document.querySelector("#chat-menu") || undefined);

	const fixture = h("div");
	document.body.append(fixture);
	try {
		await testVueComponents(fixture, step, escape);
		await testFirstConnection(fixture, step, engine.providers.providers.value.find((item) => item.id === "demo")!);
	} finally {
		fixture.remove();
	}
	if (origin) steps.push(...await testModelManagement(engine, origin), ...await testAccountLogin(engine));
	return steps;
}
