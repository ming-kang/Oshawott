import { defineComponent, onBeforeUnmount, shallowRef, watch, type PropType } from "vue";
import type { RunFailure, RunFailureReason } from "@earendil-works/pi-durable";
import { CopyButton, Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { describeError, type ErrorDescription } from "./errors.ts";
import { t } from "./i18n/index.ts";
import { useAction } from "./ui.ts";

const FAILURE_LABELS = {
	no_model: "failure.no_model", model_error: "failure.model_error", interrupted: "failure.interrupted", turn_limit: "failure.turn_limit",
	aborted: "failure.aborted", reset: null, faulted: null, orphaned: null, restart_limit: null, nothing_to_answer: null,
} as const satisfies Record<RunFailureReason, string | null>;

const errorHeadline = (description: ErrorDescription) => {
	switch (description.kind) {
		case "auth": return t("error.auth");
		case "rate_limit": return t("error.rateLimit");
		case "overloaded": return t("error.overloaded");
		case "bad_request": return t("error.badRequest");
		case "network": return t("error.network");
		case "timeout": return t("error.timeout");
		case "server": return t("error.server", description.status === undefined ? "" : ` (${description.status})`);
		default: return t("failure.model_error");
	}
};

/** What the provider says about these only repeats the headline. */
const SELF_EXPLANATORY: ReadonlySet<ErrorDescription["kind"]> = new Set(["overloaded", "server", "network", "timeout"]);

const RetryButton = defineComponent({
	props: { controller: { type: Object as PropType<PanelController>, required: true } },
	setup(props) {
		const { pending, run } = useAction();
		return () => <button class="btn small" id="retry" type="button" disabled={pending.value || !props.controller.store.ready.value}
			onClick={() => void run(() => props.controller.retry())}><Icon name="refresh" size={13} />{t("failure.retry")}</button>;
	},
});

export const ErrorNotice = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		tone: { type: String as PropType<"error" | "warn">, required: true },
		raw: { type: String, required: true },
		raws: { type: Array as PropType<readonly string[]> },
		retryAt: { type: Number },
		retryable: Boolean,
		recovered: Boolean,
		reason: { type: String },
	},
	setup(props) {
		const now = shallowRef(Date.now());
		let timer: ReturnType<typeof setInterval> | undefined;
		watch(() => props.retryAt, (at) => {
			if (at !== undefined && timer === undefined) timer = setInterval(() => { now.value = Date.now(); }, 1000);
			else if (at === undefined && timer !== undefined) { clearInterval(timer); timer = undefined; }
		}, { immediate: true });
		onBeforeUnmount(() => clearInterval(timer));
		const raws = () => [...new Set(props.raws?.length ? props.raws : [props.raw])];
		const description = () => describeError(props.raw);
		const headline = () => errorHeadline(description());
		const auth = () => description().kind === "auth";
		const notice = (tone: "error" | "warn", role: "alert" | "status") => (
			<div class="notice" data-tone={tone} data-reason={props.reason} role={role}>
				<span class="notice-icon"><Icon name="alert" size={16} /></span>
				<div class="notice-body">
					{!props.recovered && <div class="notice-headline">{headline()}
						{props.retryAt !== undefined && <span class="notice-retry">{t("live.retryIn", Math.max(0, Math.round((props.retryAt - now.value) / 1000)))}</span>}</div>}
					{!SELF_EXPLANATORY.has(description().kind) && description().summary && <div class="notice-summary">{description().summary}</div>}
					<details class="notice-raw">
						<summary><Icon name="chevron" size={13} />{t("error.showRaw")}</summary>
						<div class="notice-raw-body">
							<CopyButton text={raws().join("\n\n")} />
							{raws().map((part) => <pre>{part}</pre>)}
						</div>
					</details>
					{(props.retryable || auth()) && <div class="notice-actions">
						{props.retryable && <RetryButton controller={props.controller} />}
						{auth() && <button class="btn small" type="button" onClick={() => props.controller.openSettings()}>{t("model.manage")}</button>}
					</div>}
				</div>
			</div>
		);
		return () => props.recovered ? (
			<details class="notice-recovered">
				<summary><Icon name="alert" size={14} /><span class="notice-recovered-label">{(props.raws?.length ?? 0) > 1 ? t("error.retriedTimes", props.raws!.length) : t("error.recovered")} · {headline()}</span><Icon name="chevron" size={14} /></summary>
				{notice("error", "status")}
			</details>
		) : notice(props.tone, props.tone === "error" ? "alert" : "status");
	},
});

export const FailureNotice = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true }, failure: { type: Object as PropType<RunFailure>, required: true },
		raw: { type: String },
	},
	setup(props) {
		return () => {
			const failure = props.failure;
			if (failure.reason === "aborted") return <div class="divider"><span>{t("failure.aborted")}</span></div>;
			if (failure.reason === "model_error") {
				const raw = failure.detail && failure.detail !== props.raw ? failure.detail : (props.raw ?? failure.detail ?? "");
				return <ErrorNotice controller={props.controller} tone="error" raw={raw} retryable reason={failure.reason} />;
			}
			const label = FAILURE_LABELS[failure.reason];
			return (
				<div class="notice" data-tone="error" data-reason={failure.reason} role="alert">
					<span class="notice-icon"><Icon name="alert" size={16} /></span>
					<div class="notice-body"><div>{label ? t(label) : t("failure.other", failure.reason)}</div>{failure.detail && <div class="notice-detail">{failure.detail}</div>}
						{failure.reason === "no_model" ? <button class="btn small" type="button" onClick={() => props.controller.openModelMenu()}>{t("model.choose")}</button>
							: <RetryButton controller={props.controller} />}
					</div>
				</div>
			);
		};
	},
});
