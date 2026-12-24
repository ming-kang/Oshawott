import { defineComponent, nextTick, onBeforeUnmount, shallowRef, watch, type PropType } from "vue";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { ToolResultEntry, type EntryId, type EntryRecord } from "@earendil-works/pi-durable";
import { AssistantView } from "./assistant-view.ts";
import { CopyButton, Icon, NativeView } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { ErrorNotice } from "./notices.tsx";
import { ToolCard } from "./tool-card.ts";
import type { ErrorNoticeSpec, TranscriptItem } from "./transcript-model.ts";
import { h } from "./ui.ts";

/** `auto` hides a step of a folded run unless its card is open. */
export type StepFold = "shown" | "auto" | "hidden";

const SENT_AT = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const AssistantRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true }, item: { type: Object as PropType<TranscriptItem>, required: true },
		cards: { type: Object as PropType<Map<string, ToolCard>>, required: true }, syncCards: { type: Function as PropType<() => void>, required: true },
		fold: String as PropType<StepFold>,
		notice: { type: Object as PropType<ErrorNoticeSpec> },
		forkFrom: Number,
		disabled: Boolean,
	},
	setup(props) {
		const assistant = new AssistantView();
		const registered = new Set<string>();
		const presentation = shallowRef({ live: false, startsWithStep: false, endsWithStep: false, copy: "", timestamp: 0 });
		watch(() => props.item, (item) => {
			let message: AssistantMessage | undefined;
			let live = false;
			if (item.kind === "live") { message = item.message; live = true; }
			else if (item.kind === "entry" && item.entry.kind === "pi.assistant") {
				const candidate = item.entry.model?.[0];
				if (candidate?.role === "assistant") message = candidate;
			}
			if (!message) return;
			const ends = assistant.update(message, live);
			for (const [id, card] of assistant.cards) { props.cards.set(id, card); registered.add(id); }
			const copy = live || message.content.some((block) => block.type === "toolCall") ? ""
				: message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n\n").trim();
			presentation.value = { live, ...ends, copy, timestamp: message.timestamp };
			void nextTick(props.syncCards);
		}, { immediate: true });
		onBeforeUnmount(() => {
			const owned = assistant.cards;
			assistant.dispose();
			for (const id of registered) if (props.cards.get(id) === owned.get(id)) props.cards.delete(id);
		});
		return () => (
			<>
				<div class="msg assistant" data-live={presentation.value.live ? "" : undefined}
					data-step-first={presentation.value.startsWithStep ? "" : undefined} data-step-last={presentation.value.endsWithStep ? "" : undefined} data-fold={props.fold}>
					<NativeView element={assistant.element} />
					{presentation.value.copy && <div class="msg-actions">
						<CopyButton text={presentation.value.copy} />
						{props.forkFrom !== undefined && <button class="icon-btn small" type="button" data-action="regenerate"
							title={t("msg.regenerate")} aria-label={t("msg.regenerate")} disabled={props.disabled}
							onClick={() => void props.controller.fork(props.forkFrom as EntryId)}><Icon name="refresh" size={14} /></button>}
						<time datetime={new Date(presentation.value.timestamp).toISOString()}>{SENT_AT.format(presentation.value.timestamp)}</time>
					</div>}
				</div>
				{props.notice && props.notice.mode !== "suppressed" && (
					<ErrorNotice controller={props.controller} tone={props.notice.mode === "retrying" ? "warn" : "error"} raw={props.notice.raw}
						raws={props.notice.mode === "recovered" ? props.notice.raws : undefined}
						retryAt={props.notice.mode === "retrying" ? props.notice.at : undefined} recovered={props.notice.mode === "recovered"} />
				)}
			</>
		);
	},
});

export const ToolResultRow = defineComponent({
	props: {
		entry: { type: Object as PropType<EntryRecord>, required: true },
		cards: { type: Object as PropType<Map<string, ToolCard>>, required: true },
	},
	setup(props) {
		const message = props.entry.model?.[0];
		if (message?.role !== "toolResult") return () => null;
		const text = message.content.map((block) => block.type === "text" ? block.text : "").join("");
		const images = message.content.filter((block) => block.type === "image");
		const diagnostics = ToolResultEntry.is(props.entry) ? props.entry.data?.diagnostics : undefined;
		let orphan: ToolCard | undefined;
		const element = h("div", { class: "msg assistant", "data-step-first": "", "data-step-last": "" }, h("div", { class: "tools" }));
		watch(() => props.cards.get(message.toolCallId), (card) => {
			if (card) card.setResult(text, message.isError, message.details, diagnostics, images);
			else if (!orphan) {
				orphan = new ToolCard(message.toolName, {});
				orphan.setResult(text, message.isError, message.details, diagnostics, images);
				element.firstElementChild?.append(orphan.element);
			}
		}, { immediate: true });
		return () => props.cards.get(message.toolCallId) ? null : <NativeView element={element} />;
	},
});
