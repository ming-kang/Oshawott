import { defineComponent, shallowRef, type PropType } from "vue";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import type { ApprovalDecision, ApprovalView } from "../contracts/chat.ts";
import { Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { showTab } from "./tab.ts";
import { toolLook } from "./tool-views/index.ts";
import { toastError } from "./ui.ts";

const ApprovalItem = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		item: { type: Object as PropType<ApprovalView>, required: true },
	},
	setup(props) {
		const pending = shallowRef(false);
		const decide = (decision: ApprovalDecision) => {
			if (pending.value) return;
			pending.value = true;
			void props.controller.session.opened.decide({ id: props.item.id, decision }, BACKGROUND_CONTEXT)
				.catch(toastError).finally(() => { pending.value = false; });
		};
		return () => {
			const look = toolLook(props.item.tool, {});
			const { handoff } = props.item;
			return (
				<article class="approval" data-approval={props.item.id} data-tool={props.item.tool} role="alertdialog" aria-label={t("approval.title")}>
					<div class="approval-head"><span class="tool-icon"><Icon name={look.icon} size={14} /></span>
						<strong>{handoff ? t("handoff.title") : t("approval.ask", look.label)}</strong><span class="approval-site">{props.item.site}</span></div>
					<div class="approval-target" title={props.item.target}>{props.item.target}</div>
					{props.item.sends !== undefined && <pre class="approval-code" tabindex={0} aria-label={t("approval.sends")}>{props.item.sends}</pre>}
					{props.item.code !== undefined && <pre class="approval-code" tabindex={0} aria-label={t("approval.code")}>{props.item.code}</pre>}
					<div class="approval-actions">
						{handoff?.tabId !== undefined && <button class="btn small" type="button" data-action="show-tab" onClick={() => void showTab(handoff.tabId!).catch(toastError)}>{t("handoff.show")}</button>}
						<button class="btn small ghost" type="button" data-decision="deny" disabled={pending.value} onClick={() => decide("deny")}>{t(handoff ? "handoff.skip" : "approval.deny")}</button>
						<button class="btn small primary" type="button" data-decision="allow" disabled={pending.value} onClick={() => decide("allow")}>{t(handoff ? "handoff.done" : "approval.allow")}</button>
					</div>
				</article>
			);
		};
	},
});

export const ApprovalBar = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		return () => (
			<section class="approvals" id="approvals" aria-label={t("approval.title")} hidden={!props.controller.session.approvals.value.length}>
				{props.controller.session.approvals.value.map((item) => <ApprovalItem controller={props.controller} item={item} key={item.id} />)}
			</section>
		);
	},
});
