import { computed, nextTick, shallowRef, watch } from "vue";
import type { WorkspaceEntry } from "../contracts/workspace.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { nameOf, parentOf, WORKSPACE } from "../lib/workspace-path.ts";
import { Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { mentionOf, openMention } from "./mentions.ts";
import { useCombobox } from "./ui.ts";

const MAX_OPTIONS = 8;

export function useMentions(controller: PanelController) {
	const { composer } = controller;
	const open = shallowRef<{ start: number; end: number; query: string }>();
	const found = shallowRef<readonly WorkspaceEntry[]>([]);
	const options = computed(() => open.value ? found.value : []);
	let dismissed: number | undefined;

	const update = () => {
		const area = composer.prompt.value;
		const end = area?.selectionStart ?? 0;
		const mention = area && document.activeElement === area && end === area.selectionEnd ? openMention(area.value.slice(0, end)) : undefined;
		if (mention?.start !== dismissed) dismissed = undefined;
		open.value = mention && dismissed === undefined ? { ...mention, end } : undefined;
	};
	const hide = () => { open.value = undefined; };
	const dismiss = () => {
		dismissed = open.value?.start;
		hide();
	};
	watch(() => composer.text, (text) => {
		if (dismissed !== undefined && text[dismissed] !== "@") dismissed = undefined;
	});
	watch(() => open.value?.query, async (query, _previous, onCleanup) => {
		if (query === undefined || !controller.session.engine) return;
		let current = true;
		onCleanup(() => { current = false; });
		const entries = await controller.engine.workspace.search({ query, limit: MAX_OPTIONS }, BACKGROUND_CONTEXT).catch(() => []);
		if (current) found.value = entries;
	});

	const pick = ({ path, kind }: WorkspaceEntry) => {
		if (!open.value) return;
		const { start, end } = open.value;
		composer.replaceText(start, end, mentionOf(path, kind === "directory"));
		hide();
	};
	const { list, active, navigate } = useCombobox(options, pick);

	return {
		update: () => void nextTick(update),
		hide,
		/** Whether the open list used the key. */
		keydown(event: KeyboardEvent): boolean {
			if (!options.value.length || event.isComposing || event.keyCode === 229 || event.shiftKey) return false;
			if (event.key === "Escape") dismiss();
			else if (event.key === "Tab") pick(options.value[active.value]!);
			else if (["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) navigate(event);
			else return false;
			event.preventDefault();
			return true;
		},
		inputAttrs: () => options.value.length ? { "aria-controls": "mention-options", "aria-activedescendant": `mention-option-${active.value}` } : {},
		menu: () => options.value.length ? (
			<div class="mention-menu" id="mention-options" role="listbox" aria-label={t("view.workspace")} ref={list}>
				{options.value.map((entry, index) => (
					<button class={{ "menu-item": true, active: active.value === index }} id={`mention-option-${index}`} type="button" role="option" tabindex={-1} aria-selected={active.value === index}
						data-path={entry.path} key={entry.path} onPointermove={() => { active.value = index; }}
						onPointerdown={(event) => event.preventDefault()} onClick={() => pick(entry)}>
						<Icon name={entry.kind === "directory" ? "folder" : "file"} size={14} />
						<span class="menu-item-name">{nameOf(entry.path)}</span>
						<span class="mention-folder">{parentOf(entry.path).slice(WORKSPACE.length + 1)}</span>
					</button>
				))}
			</div>
		) : null,
	};
}
