import { computed, defineComponent, shallowRef, watch, type PropType } from "vue";
import type { LoginView, ProviderSummary } from "../contracts/providers.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { copyText, toast, toastError, useAction } from "./ui.ts";

const context = BACKGROUND_CONTEXT;

export const LoginCard = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		provider: { type: Object as PropType<ProviderSummary> },
		onSignOut: { type: Function as PropType<(event: MouseEvent) => void>, required: true },
		onSignedIn: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const { pending: busy, run } = useAction();
		const answering = shallowRef(false);
		const seen = new Set<string>();
		const session = computed(() => props.provider && props.controller.store.logins.value.find((login) => login.provider === props.provider!.id));
		watch(session, (current) => {
			if (!current || current.status === "pending" || current.status === "failed" || seen.has(current.id)) return;
			seen.add(current.id);
			void props.controller.session.engine?.providers.dismissLogin({ id: current.id }, context).catch(() => undefined);
			if (current.status === "done") props.onSignedIn();
		}, { immediate: true });
		const start = (provider: ProviderSummary) => {
			void run(async () => {
				await props.controller.engine.providers.startLogin({ provider: provider.id }, context);
			});
		};
		const pending = (current: LoginView) => {
			const status = current.progress ?? (current.url || current.userCode || current.prompt ? "" : t("login.starting"));
			const cancel = <button class="btn ghost" id="login-cancel" type="button" onClick={() => void props.controller.session.engine?.providers.cancelLogin({ id: current.id }, context).catch(toastError)}>{t("cancel")}</button>;
			return <>
				{status && <p class="login-status" id="login-status" role="status"><span class="spinner" />{status}</p>}
				{current.userCode && <div class="login-row"><code class="login-code" id="login-code">{current.userCode}</code>
					<button class="btn small" id="login-copy" type="button" onClick={async () => { if (await copyText(current.userCode!)) toast(t("copied")); else toast(t("copyFailed"), "error"); }}>
						<Icon name="copy" size={14} />{t("copy")}</button></div>}
				{current.url && <a class="btn" id="login-open" href={current.url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />{t("login.open")}</a>}
				{current.prompt && (
					<form class="login-prompt" onSubmit={(event) => {
						event.preventDefault();
						const form = event.currentTarget as HTMLFormElement;
						const field = form.elements.namedItem("answer") as HTMLInputElement | HTMLSelectElement;
						const value = field.value;
						field.value = "";
						answering.value = true;
						void props.controller.session.engine?.providers.answerLogin({ id: current.id, promptId: current.prompt!.id, value }, context)
							.catch(toastError).finally(() => { answering.value = false; });
					}}>
						<label class="provider-field"><span>{current.prompt.kind === "code" ? t("login.pasteCode") : current.prompt.message}</span>
							{current.prompt.kind === "select"
								? <select class="input" id="login-answer" name="answer" disabled={answering.value}>{current.prompt.options.map((option) => <option value={option.id}>{option.label}</option>)}</select>
								: <input class="input" id="login-answer" name="answer" type={current.prompt.kind === "secret" ? "password" : "text"}
									placeholder={current.prompt.placeholder} autocomplete="off" spellcheck="false" disabled={answering.value} />}
						</label>
						<div class="login-row"><button class="btn primary" id="login-continue" type="submit" disabled={answering.value}>{t("login.continue")}</button>{cancel}</div>
					</form>
				)}
				{!current.prompt && cancel}
			</>;
		};
		return () => {
			const provider = props.provider;
			if (!provider?.oauth) return null;
			const current = session.value;
			return (
				<div class="login-card" id="provider-login">
					{current?.status === "pending" ? pending(current) : (
						<>
							{current?.status === "failed" && <p class="login-error" id="login-error" role="alert">{current.error === "http" ? t("login.error.http", current.httpStatus ?? "") : t(`login.error.${current.error ?? "unknown"}`)}</p>}
							{provider.auth === "oauth" ? (
								<button class="btn" id="login-out" type="button" disabled={busy.value} aria-haspopup="dialog" onClick={props.onSignOut}>{t("login.signOut")}</button>
							) : (
								<button class="btn" id="login-start" type="button" disabled={busy.value} onClick={() => start(provider)}>
									<Icon name="key" size={14} />{t("login.start", provider.oauth.label.replace(/^Sign in with /, ""))}
								</button>
							)}
						</>
					)}
				</div>
			);
		};
	},
});
