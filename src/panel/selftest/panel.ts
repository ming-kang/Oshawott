import type { Workspace } from "../../contracts/chat.ts";
import { BACKGROUND_CONTEXT, type Reference } from "../../lib/chord.ts";
import { t } from "../i18n/index.ts";
import { click, input as setInput, until } from "./dom.ts";
import { testAccountLogin } from "./login.ts";
import { pickBuiltin, testModelManagement } from "./models.ts";
import { testFirstConnection, testVueComponents } from "./vue.tsx";
import { h } from "../ui.ts";

type Step = { name: string; ok: boolean; detail?: string };
type Source = Pick<Reference<typeof Workspace>,
	"chats" | "createChat" | "deleteChat" | "renameChat" | "busyMode" | "setBusyMode" | "providers" | "defaultModel" | "setDefaultConfiguration"
	| "preferences" | "setPreference"
	| "instructions" | "setInstructions" | "resetInstructions" | "logins" | "removeCredential" | "providerUsage"
>;

export async function testPanel(source: Source, origin?: string) {
	const steps: Step[] = [];
	const step = (name: string, ok: boolean, detail?: string) => steps.push({ name, ok, detail });
	const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

	const discard = async (accept = false) => {
		const dialog = await until(() => document.querySelector<HTMLDialogElement>(".confirm-dialog[open]"));
		if (dialog.querySelector(".confirm-action")?.textContent !== t("discard.action")) throw new Error("Expected discard confirmation");
		click(accept ? ".confirm-action" : ".confirm-cancel");
		await until(() => !dialog.isConnected);
	};

	// These keys are only saved and cleared locally; all model requests still use the demo provider.
	click("#settings-toggle");
	await until(() => document.activeElement?.id === "settings-back");
	step("settings opens as a named modal and receives focus", document.querySelector("#settings")?.getAttribute("aria-modal") === "true" && document.activeElement?.id === "settings-back" && document.querySelector("#settings-back")?.hasAttribute("aria-label") === true);
	const savedRows = [...document.querySelectorAll<HTMLElement>(".provider[data-provider]")];
	step("settings lists only saved providers as text rows", savedRows.length > 0 && savedRows.every((row) => {
		const provider = source.providers.value.find((item) => item.id === row.dataset.provider);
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
	step("the built-in provider list reveals additional Pi-AI providers", document.querySelector("#builtin-provider-chosen .provider-chosen-name")?.textContent === "Groq"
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
		const provider = source.providers.value.find((item) => item.id === "anthropic");
		return provider?.configured && document.querySelector('.provider[data-provider="anthropic"] .provider-head')?.textContent.includes(t("settings.modelCount", provider.models.length));
	});
	step("saving a built-in provider adds a configured text row", !document.querySelector('.provider[data-provider="anthropic"] .provider-mark'));
	click('.provider[data-provider="anthropic"] .provider-head');
	await until(() => document.querySelector("#provider-delete"));
	step("settings refresh after saving a key without exposing it", document.querySelector<HTMLInputElement>("#provider-key")?.value === "");
	click("#provider-delete");
	const removeKey = await until(() => document.querySelector<HTMLButtonElement>(".confirm-action:not(:disabled)"));
	step("an unused key shows no migration choice", !!document.querySelector(".provider-usage")?.textContent.includes(t("settings.notInUse")) && !document.querySelector("#provider-replacement"));
	removeKey.click();
	await until(() => source.providers.value.find((provider) => provider.id === "anthropic")?.configured === false
		&& !document.querySelector('.provider[data-provider="anthropic"]'));
	step("removing a built-in key hides its row", true);
	const defaultDelivery = source.busyMode.value === "steer" && document.querySelector('#settings-delivery [data-value="steer"]')?.getAttribute("aria-checked") === "true";
	click('#settings-delivery [data-value="followUp"]');
	await until(() => source.busyMode.value === "followUp");
	step("delivery defaults to Steer and Settings updates the busy-mode preference", defaultDelivery && document.querySelector('#settings-delivery [data-value="followUp"]')?.getAttribute("aria-checked") === "true");
	click('#settings-delivery [data-value="steer"]');
	await until(() => source.busyMode.value === "steer");
	const defaultTitlePreference = source.preferences.value.autoTitle === false && !document.querySelector<HTMLInputElement>("#settings-autoTitle")?.checked;
	click("#settings-autoTitle");
	await until(() => source.preferences.value.autoTitle && document.querySelector<HTMLInputElement>("#settings-autoTitle")?.checked === true);
	click("#settings-autoTitle");
	await until(() => !source.preferences.value.autoTitle);
	click("#settings-autoCompaction");
	await until(() => !source.preferences.value.autoCompaction);
	click("#settings-autoRetry");
	await until(() => !source.preferences.value.autoRetry);
	click("#settings-autoCompaction");
	await until(() => source.preferences.value.autoCompaction);
	click("#settings-autoRetry");
	await until(() => source.preferences.value.autoRetry);
	step("conversation preferences default safely and round-trip through native checkboxes", defaultTitlePreference && source.preferences.value.autoCompaction && source.preferences.value.autoRetry);
	const defaultConfirm = !source.preferences.value.confirmActions && !document.querySelector<HTMLInputElement>("#settings-confirmActions")?.checked;
	click("#settings-confirmActions");
	await until(() => source.preferences.value.confirmActions && document.querySelector<HTMLInputElement>("#settings-confirmActions")?.checked === true);
	click("#settings-confirmActions");
	await until(() => !source.preferences.value.confirmActions);
	step("asking before page actions is off by default and round-trips through its checkbox", defaultConfirm);
	const originalInstructions = source.instructions.value;
	const instructions = document.querySelector<HTMLTextAreaElement>("#settings-instructions")!;
	const details = document.querySelector<HTMLDetailsElement>("#settings-instructions-details")!;
	step("global instructions start collapsed and open with the saved text", !details.open && details.contains(instructions)
		&& instructions.value === originalInstructions);
	details.open = true;
	instructions.value = "Panel smoke unsaved instructions";
	instructions.dispatchEvent(new Event("input", { bubbles: true }));
	await source.setInstructions({ instructions: "Other panel instructions" }, BACKGROUND_CONTEXT);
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
	instructions.value = "Panel smoke instructions";
	instructions.dispatchEvent(new Event("input", { bubbles: true }));
	click("#instructions-save");
	await until(() => source.instructions.value === "Panel smoke instructions" && document.querySelector<HTMLButtonElement>("#instructions-save")?.disabled === false);
	setInput("#settings-instructions", "Keep my draft");
	click("#instructions-restore");
	(await until(() => document.querySelector<HTMLButtonElement>(".confirm-cancel"))).click();
	await until(() => document.activeElement?.id === "instructions-restore");
	step("cancelling restore preserves both the saved instructions and unsaved draft",
		source.instructions.value === "Panel smoke instructions" && instructions.value === "Keep my draft");
	click("#instructions-restore");
	(await until(() => document.querySelector<HTMLButtonElement>(".confirm-action"))).click();
	await until(() => source.instructions.value === originalInstructions && instructions.value === originalInstructions);
	step("global instructions save and restore without clobbering their editor", true);
	instructions.value = " \n\t ";
	instructions.dispatchEvent(new Event("input", { bubbles: true }));
	click("#instructions-save");
	await until(() => source.instructions.value === originalInstructions && instructions.value === originalInstructions && document.querySelector<HTMLButtonElement>("#instructions-save")?.disabled === false);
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

	click("#chats-toggle");
	await until(() => document.querySelector("#chat-drawer")?.contains(document.activeElement));
	step("chat rows are buttons inside a focus-managed dialog", document.querySelector("#chat-drawer")?.getAttribute("role") === "dialog" && document.querySelector(".chat-select") instanceof HTMLButtonElement && document.querySelector("#chat-drawer")?.contains(document.activeElement) === true);
	document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
	await until(() => document.activeElement?.id === "chat-search");
	setInput("#chat-search", "missing-" + crypto.randomUUID());
	await until(() => document.querySelector("#chat-drawer .list-empty[role=status]"));
	click(".chat-search button");
	await until(() => document.querySelector(".chat-select"));
	step("clearing an empty title search restores rows and keeps focus", document.activeElement?.id === "chat-search"
		&& !document.querySelector(".chat-search button"));
	const chatSelect = document.querySelector<HTMLElement>(".chat-select")!;
	const chatRow = chatSelect.closest<HTMLElement>(".chat-item")!;
	// The drawer slides in and the actions rise: measure the resting layout. A running chat's pulse never finishes.
	const settled = () => Promise.all(document.querySelector("#chat-drawer")!.getAnimations({ subtree: true })
		.filter((animation) => animation.effect?.getTiming().iterations !== Infinity).map((animation) => animation.finished));
	await settled();
	const idleSelect = chatSelect.getBoundingClientRect();
	chatRow.querySelector<HTMLButtonElement>('[data-action="more"]')!.click();
	const chatActions = await until(() => document.querySelector<HTMLElement>(".chat-actions-menu"));
	await settled();
	const openSelect = chatSelect.getBoundingClientRect();
	const actionsRect = chatActions.getBoundingClientRect();
	const moreRect = chatRow.querySelector<HTMLElement>('[data-action="more"]')!.getBoundingClientRect();
	step("opening a chat's menu pops over the drawer, hugs the more button and leaves the title in place",
		idleSelect.left === openSelect.left && idleSelect.top === openSelect.top && idleSelect.width === openSelect.width
		&& Boolean(document.querySelector("#chat-drawer"))
		&& Math.abs(actionsRect.right - moreRect.right) <= 2 && actionsRect.right <= innerWidth && actionsRect.bottom <= innerHeight
		&& document.querySelectorAll(".overlay:not(.leaving)").length === 1,
		JSON.stringify({ idle: idleSelect, open: openSelect, actions: actionsRect, more: moreRect }));
	const openMenu = async (id: number | undefined) => {
		const row = `.chat-item[data-id="${id}"]`;
		if (!document.querySelector(".chat-actions-menu")) click(`${row} [data-action="more"]`);
		await until(() => document.querySelector(".chat-actions-menu [data-action='rename']"));
	};
	const renamedId = source.chats.value[0]?.id;
	const originalTitle = source.chats.value[0]?.title ?? "";
	const renamedRow = document.querySelector(`.chat-item[data-id="${renamedId}"]`);
	await openMenu(renamedId);
	click('.chat-actions-menu [data-action="rename"]');
	await until(() => document.querySelector(".rename-input"));
	const rename = document.querySelector<HTMLInputElement>(".rename-input")!;
	rename.value = "Panel smoke title";
	rename.dispatchEvent(new Event("input", { bubbles: true }));
	rename.focus();
	rename.setSelectionRange(6, 11);
	const resetId = await source.createChat({ title: "Panel smoke reset" }, BACKGROUND_CONTEXT);
	await until(() => document.querySelector(`.chat-item[data-id="${resetId}"] [data-action="more"]`) !== null);
	// Two days on, this update moves every row out of "today": a row that changes day group must keep its state.
	const realNow = Date.now;
	Date.now = () => realNow() + 2 * 86_400_000;
	let regrouped = false;
	try {
		await source.renameChat({ id: resetId, title: "Panel smoke reset updated" }, BACKGROUND_CONTEXT);
		await until(() => document.querySelector(`.chat-item[data-id="${resetId}"] .chat-title`)?.textContent === "Panel smoke reset updated");
		regrouped = document.querySelector("#chat-drawer h3")?.textContent === t("chat.group.week");
	} finally { Date.now = realNow; }
	step("live chat updates preserve row identity, rename drafts and the caret across day groups", regrouped && document.querySelector(`.chat-item[data-id="${renamedId}"]`) === renamedRow
		&& document.querySelector(".rename-input") === rename && rename.value === "Panel smoke title"
		&& document.activeElement === rename && rename.selectionStart === 6 && rename.selectionEnd === 11);
	click('[data-action="save"]');
	await until(() => source.chats.value.find((chat) => chat.id === renamedId)?.title === "Panel smoke title" && !document.querySelector(".rename-input"));
	await source.renameChat({ id: renamedId!, title: originalTitle }, BACKGROUND_CONTEXT);
	step("chat titles can be edited inline without leaving the drawer", document.querySelector("#chat-drawer") !== null);
	await openMenu(resetId);
	click('.chat-actions-menu [data-action="reset"]');
	const confirmReset = await until(() => document.querySelector<HTMLButtonElement>(".confirm-action"));
	const requiresConfirm = document.activeElement?.matches(".confirm-cancel") === true
		&& document.querySelector("#confirm-subject")?.textContent === "Panel smoke reset updated";
	confirmReset.click();
	await until(() => !document.querySelector(".chat-actions-menu"));
	step("resetting a background chat keeps its row and focus-managed controls", source.chats.value.some((chat) => chat.id === resetId));
	step("reset requires confirmation and closes the menu after completion", requiresConfirm
		&& document.activeElement === document.querySelector(`.chat-item[data-id="${resetId}"] [data-action="more"]`));
	await openMenu(resetId);
	click('.chat-actions-menu [data-action="rename"]');
	await until(() => document.querySelector(".rename-input"));
	await source.deleteChat({ id: resetId }, BACKGROUND_CONTEXT);
	await until(() => !document.querySelector(`.chat-item[data-id="${resetId}"]`));
	step("a renamed chat removed elsewhere drops its draft and focuses a surviving control", !document.querySelector(".rename-input")
		&& Boolean(document.activeElement?.closest("#chat-drawer") && document.activeElement.matches("button")),
		JSON.stringify({ active: document.activeElement?.outerHTML?.slice(0, 240), rows: document.querySelectorAll(".chat-item").length }));
	click('.chat-item [data-action="more"]');
	await until(() => document.querySelector(".chat-actions-menu"));
	escape();
	await until(() => !document.querySelector(".chat-actions-menu"));
	step("Escape dismisses only the chat menu and returns focus to its button",
		Boolean(document.querySelector("#chat-drawer")) && (document.activeElement as HTMLElement)?.dataset.action === "more");
	escape();
	await until(() => !document.querySelector("#chat-drawer"));

	click("#model");
	await until(() => document.querySelector("#model-menu"));
	// Like Effort, the picker hugs its button and may overlap the composer instead of clearing it;
	// poll past the entrance animation before measuring.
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

	click("#files-toggle");
	await until(() => document.querySelector("#files .file-list")?.getAttribute("aria-busy") === "false");
	const list = document.querySelector("#files .file-list")!;
	let refreshes = 0;
	const observer = new MutationObserver((records) => { refreshes += records.length; });
	observer.observe(list, { attributes: true, attributeFilter: ["aria-busy"] });
	let backgroundId: number | undefined;
	try {
		backgroundId = await source.createChat({ title: "Background refresh check" }, BACKGROUND_CONTEXT);
		await until(() => source.chats.value.some((chat) => chat.id === backgroundId));
		await source.deleteChat({ id: backgroundId }, BACKGROUND_CONTEXT);
		await until(() => !source.chats.value.some((chat) => chat.id === backgroundId));
		backgroundId = undefined;
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		step("unrelated workspace changes do not re-query the file sheet", refreshes === 0);
	} finally {
		observer.disconnect();
		if (backgroundId !== undefined) await source.deleteChat({ id: backgroundId }, BACKGROUND_CONTEXT);
		click("#files-back");
		await until(() => !document.querySelector("#files"));
	}

	// An edit keeps the conversation title and opens a different version.
	const parentTitle = document.querySelector<HTMLElement>("#title")?.textContent ?? "";
	const chatsBefore = source.chats.value.length;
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
		&& document.activeElement === userRows[0]!.querySelector('[data-action="edit"]') && source.chats.value.length === chatsBefore);
	userRows[0]!.querySelector<HTMLElement>('[data-action="edit"]')!.click();
	const newEdit = await until(() => document.querySelector<HTMLTextAreaElement>(".user-edit-text"));
	newEdit.value = "Edited by the panel smoke";
	newEdit.dispatchEvent(new Event("input", { bubbles: true }));
	newEdit.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await discard();
	click("#new-chat");
	await discard();
	step("cancelling discard keeps inline edits without a sheet", newEdit.isConnected && newEdit.value === "Edited by the panel smoke");
	click(".user-edit-send");
	const edited = await until(() => source.chats.value.length === chatsBefore + 1
		&& source.chats.value.find((chat) => chat.fork && chat.shown && chat.title === parentTitle), 20_000);
	const editedTexts = await until(() => {
		const texts = [...document.querySelectorAll<HTMLElement>(".msg.user .user-text")].map((item) => item.textContent);
		return texts.length === 1 && texts[0] === "Edited by the panel smoke" ? texts : undefined;
	}, 20_000);
	step("editing a user message opens a new version and keeps the original",
		document.querySelector("#title")?.textContent === parentTitle && editedTexts !== undefined
			&& source.chats.value.some((chat) => chat.id === edited.fork?.parent && chat.group === edited.group && !chat.shown),
		JSON.stringify(source.chats.value.map((chat) => chat.title)));

	click("#title button");
	const titleInput = await until(() => document.querySelector<HTMLInputElement>(".topbar .rename-input"));
	setInput(".topbar .rename-input", "Discard title");
	titleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await until(() => document.activeElement?.matches("#title button"));
	step("Escape cancels a header rename and restores focus", document.activeElement?.textContent === parentTitle);
	click("#title button");
	await until(() => document.activeElement?.matches(".topbar .rename-input"));
	const sharedTitle = "Shared title " + "long".repeat(80);
	setInput(".topbar .rename-input", sharedTitle);
	click('.topbar [data-action="save"]');
	await until(() => document.activeElement?.matches("#title button") && document.activeElement.textContent === sharedTitle);
	step("header rename updates both versions without expanding the bar", source.chats.value.filter((chat) => chat.group === edited.group && chat.title === sharedTitle).length === 2
		&& document.querySelector(".topbar")!.scrollWidth <= innerWidth);
	await source.renameChat({ id: edited.id, title: parentTitle }, BACKGROUND_CONTEXT);
	await until(() => document.querySelector("#title")?.textContent === parentTitle);

	setInput("#prompt", "Draft for the edit");
	const previous = document.querySelector<HTMLButtonElement>('[data-action="previous-version"]')!;
	previous.focus();
	previous.click();
	await until(() => source.chats.value.some((chat) => chat.id === edited.fork?.parent && chat.shown)
		&& document.querySelector(".version-switch")?.textContent === "1/2");
	step("previous version restores the original message and its own composer",
		document.querySelector(".msg.user .user-text")?.textContent === original && prompt.value === originalPrompt
			&& !!document.querySelector('[data-action="previous-version"]:disabled')
			&& document.activeElement === document.querySelector('[data-action="next-version"]'));
	click('[data-action="next-version"]');
	await until(() => source.chats.value.some((chat) => chat.id === edited.id && chat.shown)
		&& document.querySelector(".version-switch")?.textContent === "2/2");
	step("next version restores the edit and its draft", prompt.value === "Draft for the edit"
		&& !!document.querySelector('[data-action="next-version"]:disabled'));
	setInput("#prompt", "");
	click("#chats-toggle");
	await until(() => document.querySelector(`.chat-item[data-id="${edited.id}"][data-current]`));
	step("both versions share one drawer row with the original title",
		[...document.querySelectorAll(".chat-title")].filter((item) => item.textContent === parentTitle).length === 1
			&& !document.querySelector(`.chat-item[data-id="${edited.fork?.parent}"]`));
	await openMenu(edited.id);
	click('.chat-actions-menu [data-action="remove"]');
	const deletion = await until(() => document.querySelector<HTMLDialogElement>(".confirm-dialog[open]"));
	const wholeChat = deletion.querySelector("#confirm-subject")?.textContent === parentTitle
		&& deletion.querySelector(".confirm-action")?.textContent === t("chat.deleteAll");
	deletion.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
	deletion.click();
	await until(() => !document.querySelector(".confirm-dialog"));
	step("dismissing whole-chat deletion keeps both versions, the drawer and the focused menu item", wholeChat
		&& source.chats.value.filter((chat) => chat.group === edited.group).length === 2
		&& document.activeElement?.matches('.chat-actions-menu [data-action="remove"]') === true && !!document.querySelector("#chat-drawer"));
	escape();
	escape();
	await until(() => !document.querySelector("#chat-drawer"));

	const fixture = h("div");
	document.body.append(fixture);
	try {
		await testVueComponents(fixture, step, escape);
		await testFirstConnection(fixture, step, source.providers.value.find((item) => item.id === "demo")!);
	} finally {
		fixture.remove();
	}
	if (origin) steps.push(...await testModelManagement(source, origin), ...await testAccountLogin(source));
	return steps;
}
