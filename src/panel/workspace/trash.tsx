import { defineComponent, shallowRef, watch, type PropType } from "vue";
import type { TrashedEntry } from "../../contracts/workspace.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { BACKGROUND_CONTEXT } from "../../lib/chord.ts";
import { TRASH_KEPT_MS } from "../../lib/file-limits.ts";
import { nameOf } from "../../lib/workspace-path.ts";
import { Icon } from "../components.tsx";
import type { PanelController } from "../controller.ts";
import { t } from "../i18n/index.ts";
import { errorMessage, useAction } from "../ui.ts";

const context = BACKGROUND_CONTEXT;
const DAY_MS = 24 * 60 * 60 * 1000;
const daysLeft = (at: number) => Math.max(1, Math.ceil((at + TRASH_KEPT_MS - Date.now()) / DAY_MS));

export const TrashSheet = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { workspace, overlays } = props.controller;
		const items = shallowRef<readonly TrashedEntry[]>();
		const error = shallowRef("");
		const { pending, run } = useAction();
		watch(() => workspace.usage.value?.revision, async () => {
			try {
				items.value = await props.controller.engine.workspace.trash(context);
			} catch (reason) {
				error.value = errorMessage(reason);
			}
		}, { immediate: true });
		const purge = (event: MouseEvent, ids?: string[]) => overlays.confirm(event, {
			subject: t("deleteTitle", ids ? nameOf(items.value!.find((item) => item.id === ids[0])!.from) : t("tool.items", items.value!.length)),
			action: t("delete"),
			run: () => props.controller.engine.workspace.purge({ ids }, context),
		});
		return () => (
			<section class="sheet" id="trash" aria-label={t("workspace.trash")}>
				<div class="panel-head">
					<button class="icon-btn" id="trash-back" type="button" title={t("back")} aria-label={t("back")} onClick={() => overlays.close()}><Icon name="back" size={18} /></button>
					<span class="panel-title">{t("workspace.trash")}</span>
					{!!items.value?.length && <button class="btn small ghost danger" id="trash-empty" type="button" aria-haspopup="dialog" onClick={(event) => purge(event)}>{t("workspace.purge")}</button>}
				</div>
				<div class="entry-list" role="list">
					{error.value ? <div class="list-empty" role="alert">{error.value}</div> : items.value?.length === 0 && <div class="list-empty" role="status">{t("workspace.trashEmpty")}</div>}
					{items.value?.map(({ id, from, kind, size, at }) => (
						<div class="entry" role="listitem" data-path={from} key={id}>
							<span class="entry-mark"><Icon name={kind === "directory" ? "folder" : "file"} size={18} /></span>
							<span class="entry-main" title={from}>
								<span class="entry-name">{nameOf(from)}</span>
								<span class="entry-detail">{formatBytes(size)} · {t("workspace.daysLeft", daysLeft(at))}</span>
							</span>
							<button class="btn small" type="button" data-action="restore" disabled={pending.value} aria-label={`${t("workspace.restore")}: ${nameOf(from)}`}
								onClick={() => void run(() => props.controller.engine.workspace.restore({ ids: [id] }, context))}>{t("workspace.restore")}</button>
							<button class="icon-btn small" type="button" data-action="purge" title={t("delete")} aria-label={`${t("delete")}: ${nameOf(from)}`} aria-haspopup="dialog"
								onClick={(event) => purge(event, [id])}><Icon name="trash" size={15} /></button>
						</div>
					))}
				</div>
			</section>
		);
	},
});
