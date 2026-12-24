import { computed, defineComponent, onBeforeUnmount, onMounted, shallowReactive, shallowRef, watch, type PropType } from "vue";
import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { USER_ENTRY } from "../lib/user-message.ts";
import { AssistantRow, ToolResultRow } from "./assistant-row.tsx";
import { CopyButton, Icon, Mascot, NativeView } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { MarkdownView } from "./markdown-dom.ts";
import { ErrorNotice, FailureNotice } from "./notices.tsx";
import type { ToolCard } from "./tool-card.ts";
import { toolLook } from "./tool-views/index.ts";
import { hasVisibleAnswer, transcriptItems, transcriptRows, transcriptVersions, type ErrorNoticeSpec, type TranscriptItem } from "./transcript-model.ts";
import { useAction } from "./ui.ts";
import { UserRow } from "./user-row.tsx";

const HistoryButton = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true }, item: { type: Object as PropType<TranscriptItem>, required: true },
	},
	setup(props) {
		const { pending, run } = useAction();
		const load = () => run(() => props.controller.scroll.keepPositionWhile(() =>
			props.item.kind === "gap" ? props.controller.store.fillGap(props.item.gap) : props.controller.store.loadEarlier()));
		return () => <button class="btn small transcript-history" type="button" disabled={pending.value} onClick={() => void load()}>
			{pending.value && <span class="spinner" />}{t("transcript.loadEarlier")}</button>;
	},
});

const CompactionRow = defineComponent({
	props: { entry: { type: Object as PropType<EntryRecord>, required: true } },
	setup(props) {
		const summary = computed(() => {
			const message = props.entry.model?.[0];
			const content = message?.role === "user" ? message.content : "";
			const text = typeof content === "string" ? content : content.map((block) => block.type === "text" ? block.text : "").join("");
			return (/<summary>([\s\S]*)<\/summary>/.exec(text)?.[1] ?? text).trim();
		});
		const view = shallowRef<MarkdownView>();
		onBeforeUnmount(() => view.value?.dispose());
		return () => (
			<details class="compaction" onToggle={() => { view.value ??= new MarkdownView(summary.value); }}>
				<summary class="divider"><span class="compaction-label">{t("divider.compaction")}<Icon name="chevron" size={12} /></span></summary>
				<div class="tool-panel">
					<div class="tool-panel-content">{view.value && <NativeView element={view.value.element} />}</div>
					<div class="tool-panel-actions"><CopyButton text={summary.value} /></div>
				</div>
			</details>
		);
	},
});

const PAGE_SUGGESTIONS = [["summarize", "eye"], ["table", "table"], ["form", "form"]] as const;
const SUGGESTIONS = [["news", "search"], ["tabs", "tabs"], ["files", "folder"]] as const;

const EmptyState = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { controller } = props;
		const { store, session, tabs } = controller;
		const suggestions = () => {
			const page = tabs.current.value?.available;
			return (
				<>
					<h2>{t(page ? "suggest.page" : "suggest.any")}</h2>
					<div class="suggestions">{(page ? PAGE_SUGGESTIONS : SUGGESTIONS).map(([id, icon]) => {
						const prompt = t(`suggest.${id}.prompt`);
						return (
							<button class="suggestion" type="button" key={id} onClick={() => void controller.send(prompt)}>
								<span class="suggestion-icon"><Icon name={icon} /></span>
								<span class="suggestion-text"><span class="suggestion-name">{t(`suggest.${id}`)}</span><span class="suggestion-prompt">{prompt}</span></span>
								<Icon name="send" size={14} />
							</button>
						);
					})}</div>
				</>
			);
		};
		return () => (
			<div class="empty">
				<Mascot size={56} />
				{store.ready.value ? suggestions() : session.status === "new" && (
					<button class="btn primary" type="button" aria-haspopup="dialog"
						onClick={() => store.needsSetup.value ? controller.openProviderEditor() : controller.openSettings()}>
						{t(store.needsSetup.value ? "model.connect" : "model.manage")}
					</button>
				)}
			</div>
		);
	},
});

export const Transcript = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { store, session } = props.controller;
		const items = shallowRef<readonly TranscriptItem[]>([]);
		const cards = shallowReactive(new Map<string, ToolCard>());
		const runStates = shallowReactive(new Map<string, boolean>());
		const committed = computed(() => store.transcript.value?.items ?? []);
		const versions = computed(() => transcriptVersions(committed.value, store.chat.value?.versions ?? [], session.id));
		const model = computed(() => transcriptRows(items.value, store.live.value));
		watch(store.transcript, (view) => { items.value = view ? transcriptItems(view, items.value) : []; }, { immediate: true });
		const syncCards = () => {
			const live = store.live.value;
			const slots = new Map((live?.tools ?? []).map((slot) => [slot.callId, slot]));
			for (const [id, card] of cards) {
				if (card.settled) continue;
				const slot = slots.get(id);
				if (slot) { card.setStatus(slot.status === "done" || slot.status === "running" ? "running" : "pending"); card.setOutput(slot.output); }
				else card.setStatus(store.busy.value ? "pending" : "stopped");
			}
		};
		watch([store.live, items], syncCards, { flush: "post" });
		onMounted(syncCards);
		const row = (item: TranscriptItem, notice?: ErrorNoticeSpec, forkFrom?: EntryId) => {
			if (item.kind === "earlier" || item.kind === "gap") return <HistoryButton controller={props.controller} item={item} key={item.key} />;
			if (item.kind === "live") return <AssistantRow controller={props.controller} item={item} cards={cards} syncCards={syncCards} key={item.key} />;
			const entry = item.entry;
			if (entry.kind === "pi.user" || entry.kind === USER_ENTRY) return <UserRow controller={props.controller} entry={entry} versions={versions.value.get(entry.id)} key={item.key} />;
			if (entry.kind === "pi.assistant") return <AssistantRow controller={props.controller} item={item} cards={cards} syncCards={syncCards} notice={notice} forkFrom={forkFrom} disabled={store.forking.value || !store.ready.value} key={item.key} />;
			if (entry.kind === "pi.tool-result") return <ToolResultRow entry={entry} cards={cards} key={item.key} />;
			if (entry.kind === "pi.reset") return <div class="divider" key={item.key}><span>{t("divider.reset")}</span></div>;
			if (entry.kind === "pi.compaction") return <CompactionRow entry={entry} key={item.key} />;
			return null;
		};
		return () => {
			const view = store.transcript.value;
			const live = store.live.value;
			const busy = store.busy.value;
			const retry = live?.generation?.retry;
			const failure = !busy ? live?.runFailure : undefined;
			const fresh = session.loaded && session.status === "new";
			const empty = view ? !hasVisibleAnswer(items.value) && !busy : fresh;
			const running = (live?.tools ?? []).some((slot) => slot.status === "running");
			const partial = items.value.some((item) => item.kind === "live");
			const compacting = live?.compactions?.some((compaction) => compaction.blocking);
			const { rows, lastError } = model.value;
			return (
				<div class="thread" ref={props.controller.scroll.thread} onClick={(event) => props.controller.followFileLink(event)}>
					{view ? rows.map((entry) => entry.kind === "run" ? (
						<details class="run-fold" key={entry.key} open={runStates.get(entry.key) ?? false}
							onToggle={(event) => { runStates.set(entry.key, (event.currentTarget as HTMLDetailsElement).open); }}>
							<summary>
								<span class="run-fold-icons">{[...new Set(entry.calls.map((call) => call.name))].slice(0, 6).map((name) => <Icon name={toolLook(name, {}).icon} size={13} />)}</span>
								<span class="run-fold-label">{t("run.actions", entry.calls.length)}</span>
								{entry.failures > 0 && <span class="run-fold-failures">{t("run.failed", entry.failures)}</span>}
								<span class="run-fold-chevron"><Icon name="chevron" size={14} /></span>
							</summary>
							<div class="run-fold-body">{entry.items.map(({ item, notice, forkFrom }) => row(item, notice, forkFrom))}</div>
						</details>
					) : row(entry.row.item, entry.row.notice, entry.row.forkFrom)) : !fresh && <div class="connecting"><span class="spinner" />{t("connecting")}</div>}
					{empty && <EmptyState controller={props.controller} />}
					{busy && !partial && !running && !retry && !compacting && <div class="typing" role="status"><span /><span>{t("thinking.live")}</span></div>}
					{retry && lastError === undefined && <ErrorNotice controller={props.controller} tone="warn" raw={retry.error} retryAt={retry.at} />}
					{failure && <FailureNotice controller={props.controller} failure={failure} raw={failure.reason === "model_error" ? lastError : undefined} />}
				</div>
			);
		};
	},
});
