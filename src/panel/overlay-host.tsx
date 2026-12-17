import { defineComponent, h, nextTick, onBeforeUnmount, onMounted, shallowRef, Transition, watch } from "vue";
import type { ActiveOverlay, Confirmation, Overlays } from "./overlay.ts";
import { t } from "./i18n/index.ts";
import { errorMessage } from "./ui.ts";

const ConfirmDialog = defineComponent<{ request: Confirmation; dismiss: () => void }>((props) => {
	const dialog = shallowRef<HTMLDialogElement>();
	const pending = shallowRef(false);
	const error = shallowRef("");
	onMounted(() => dialog.value!.showModal());
	onBeforeUnmount(() => dialog.value?.close());
	const cancel = () => {
		if (pending.value) return;
		props.dismiss();
		props.request.onCancel?.();
	};
	const submit = async () => {
		if (pending.value || props.request.disabled?.()) return;
		pending.value = true;
		error.value = "";
		try {
			await props.request.run?.();
		} catch (reason) {
			error.value = errorMessage(reason);
			pending.value = false;
			await nextTick();
			dialog.value?.querySelector<HTMLButtonElement>(".confirm-action")?.focus();
			return;
		}
		if (!dialog.value?.open) return;
		dialog.value.close();
		props.dismiss();
		props.request.onSuccess?.();
	};
	return () => (
		<dialog class="confirm-dialog" ref={dialog} aria-labelledby="confirm-subject" aria-describedby="confirm-message"
			onCancel={(event) => { event.preventDefault(); cancel(); }}
			onClick={(event) => { if (event.target === event.currentTarget) cancel(); }}>
			<div class="confirm-body">
				<strong id="confirm-subject">{props.request.subject}</strong>
				<p id="confirm-message">{props.request.message}</p>
				{props.request.content?.(pending.value)}
				{error.value && <div class="confirm-error" role="alert">{error.value}</div>}
				<div class="confirm-actions">
					<button class="btn small confirm-cancel" type="button" autofocus disabled={pending.value} onClick={cancel}>{t("settings.cancel")}</button>
					<button class="btn small danger confirm-action" type="button" aria-busy={pending.value} disabled={pending.value || props.request.disabled?.()} onClick={submit}>
						{pending.value && <span class="spinner" />}{props.request.action}
					</button>
				</div>
			</div>
		</dialog>
	);
}, { props: ["request", "dismiss"] });

const POPOVER_GAP = 8;
const POPOVER_MAX_HEIGHT = 420;
const FOCUSABLE = "a[href], button, input, select, textarea, summary, [contenteditable='true'], [tabindex]";

function focusable(root: ParentNode): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) =>
		!element.matches(":disabled") && element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest("[inert]"),
	);
}

function focusRelative(anchor: HTMLElement, direction: 1 | -1) {
	const items = focusable(document);
	const index = items.indexOf(anchor);
	const target = items[index + direction] ?? items[direction > 0 ? 0 : items.length - 1];
	target?.focus({ preventScroll: true });
}

function elementOf(value: unknown): HTMLElement | undefined {
	if (value instanceof HTMLElement) return value;
	const element = (value as { $el?: unknown } | null)?.$el;
	return element instanceof HTMLElement ? element : undefined;
}

function placePopover(root: HTMLElement, active: ActiveOverlay) {
	const { anchor, boundary } = active;
	const anchorRect = anchor.getBoundingClientRect();
	const boundaryRect = boundary?.getBoundingClientRect() ?? anchorRect;
	const gutter = innerWidth <= 380 ? 8 : 12;
	const alignEnd = active.align === "end";
	const maxWidth = Math.max(0, (alignEnd ? anchorRect.right : innerWidth - anchorRect.left) - gutter);
	root.style.left = "0px";
	root.style.right = "auto";
	root.style.top = "0px";
	root.style.bottom = "auto";
	root.style.maxWidth = `${maxWidth}px`;
	root.style.maxHeight = `${POPOVER_MAX_HEIGHT}px`;
	const above = Math.max(0, boundaryRect.top - POPOVER_GAP - gutter);
	const below = Math.max(0, innerHeight - boundaryRect.bottom - POPOVER_GAP - gutter);
	const desired = Math.min(root.scrollHeight, POPOVER_MAX_HEIGHT);
	const side = above >= Math.min(desired, 220) || above >= below ? "above" : "below";
	const available = side === "above" ? above : below;
	root.dataset.side = side;
	root.dataset.align = alignEnd ? "end" : "start";
	root.style.maxHeight = `${available}px`;
	const width = root.offsetWidth;
	const preferredLeft = alignEnd ? anchorRect.right - width : anchorRect.left;
	root.style.left = `${Math.round(Math.max(gutter, Math.min(preferredLeft, innerWidth - gutter - width)))}px`;
	const height = root.offsetHeight;
	const preferredTop = side === "above" ? boundaryRect.top - POPOVER_GAP - height : boundaryRect.bottom + POPOVER_GAP;
	root.style.top = `${Math.round(Math.max(gutter, Math.min(preferredTop, innerHeight - gutter - height)))}px`;
}

export const OverlayHost = defineComponent<{ overlays: Overlays }>((props) => {
	let root: HTMLElement | undefined;
	let observer: ResizeObserver | undefined;
	let revision = 0;
	let rootKey = 0;

	const place = () => {
		const active = props.overlays.current.value;
		if (active?.kind === "popover" && root?.isConnected && rootKey === active.key) placePopover(root, active);
	};
	const disconnect = () => {
		observer?.disconnect();
		observer = undefined;
	};

	const bindRoot = (key: number, value: unknown) => {
		const element = elementOf(value);
		if (element) {
			// When a popover stacks over a base layer both refs fire; the current overlay wins.
			const primary = props.overlays.current.value?.key === key;
			if (!primary && rootKey === props.overlays.current.value?.key) return;
			root = element;
			rootKey = key;
			place();
		} else if (rootKey === key) root = undefined;
	};

	const stop = watch(props.overlays.current, async (active, previous) => {
		const ticket = ++revision;
		disconnect();
		if (previous && previous !== props.overlays.under.value) previous.anchor.setAttribute("aria-expanded", "false");
		if (!active) { root = undefined; return; }
		await nextTick();
		if (ticket !== revision || props.overlays.current.value !== active) return;
		if (active.kind === "popover") {
			if (!root) return;
			place();
			observer = new ResizeObserver(place);
			observer.observe(root);
			observer.observe(active.anchor);
			if (active.boundary) observer.observe(active.boundary);
		} else if (root && !active.resumed) {
			const items = focusable(root);
			const target = items.find((item) => item.autofocus) ?? items[0] ?? root;
			target.focus({ preventScroll: true });
		}
	}, { flush: "post" });

	// A successful deletion may have removed the control the dialog would restore.
	watch(props.overlays.confirmation, (request) => {
		if (!request && document.activeElement === document.body && root?.isConnected) focusable(root)[0]?.focus({ preventScroll: true });
	}, { flush: "post" });

	const keydown = (event: KeyboardEvent) => {
		const active = props.overlays.current.value;
		if (!active || props.overlays.confirmation.value || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
		if (event.key === "Escape") {
			event.preventDefault();
			const field = event.target;
			if (field instanceof HTMLInputElement && field.type === "search" && field.value && root?.contains(field)) {
				field.value = "";
				field.dispatchEvent(new Event("input", { bubbles: true }));
				return;
			}
			props.overlays.close();
			return;
		}
		if (event.key !== "Tab" || !root) return;
		if (active.kind === "popover") {
			event.preventDefault();
			const direction = event.shiftKey ? -1 : 1;
			props.overlays.close();
			focusRelative(active.anchor, direction);
			return;
		}
		const items = focusable(root);
		if (!items.length) {
			event.preventDefault();
			root.focus({ preventScroll: true });
			return;
		}
		const first = items[0]!;
		const last = items.at(-1)!;
		const current = document.activeElement;
		if (event.shiftKey && (current === first || !root.contains(current))) {
			event.preventDefault();
			last.focus({ preventScroll: true });
		} else if (!event.shiftKey && (current === last || !root.contains(current))) {
			event.preventDefault();
			first.focus({ preventScroll: true });
		}
	};
	// Closing a stacked popover restores its base layer synchronously; the same click must
	// not then land on the base layer's backdrop and dismiss it too.
	let swallowBackdropClick = 0;
	const outside = (event: PointerEvent) => {
		if (props.overlays.confirmation.value) return;
		const active = props.overlays.current.value;
		if (active?.kind === "popover" && root && event.target instanceof Node && !root.contains(event.target) && !active.anchor.contains(event.target)) {
			props.overlays.close();
			if (props.overlays.current.value) swallowBackdropClick = Date.now();
		}
	};
	document.addEventListener("keydown", keydown);
	document.addEventListener("pointerdown", outside, true);
	document.addEventListener("scroll", place, true);
	window.addEventListener("resize", place);
	onBeforeUnmount(() => {
		stop();
		disconnect();
		document.removeEventListener("keydown", keydown);
		document.removeEventListener("pointerdown", outside, true);
		document.removeEventListener("scroll", place, true);
		window.removeEventListener("resize", place);
	});

	return () => {
		const active = props.overlays.current.value;
		const base = props.overlays.under.value ?? (active?.kind === "popover" ? undefined : active);
		const popover = active?.kind === "popover" ? active : undefined;
		if (!base && !popover && !props.overlays.confirmation.value) return null;
		const content = (overlay: ActiveOverlay) => h(overlay.component, {
			...overlay.props,
			"data-overlay-key": overlay.key,
			...(overlay.kind === "popover" ? {} : { role: "dialog", "aria-modal": "true" }),
			onClose: () => {
				if (props.overlays.current.value?.key === overlay.key) props.overlays.close();
			},
			...(overlay.kind === "popover" ? { ref: (value: unknown) => bindRoot(overlay.key, value) } : {}),
		});
		const layer = base && (
			<Transition
				leaveActiveClass="leaving"
				onBeforeLeave={(element) => {
					(element as HTMLElement).setAttribute("inert", "");
					(element as HTMLElement).setAttribute("aria-hidden", "true");
				}}
			>
				<div class={`overlay ${base.kind}-overlay`} key={base.key} data-overlay-key={base.key} ref={(value) => bindRoot(base.key, value)}>
					<div class="backdrop" onClick={() => {
						if (Date.now() - swallowBackdropClick < 500) { swallowBackdropClick = 0; return; }
						if (props.overlays.current.value?.key === base.key) props.overlays.close();
					}} />
					{content(base)}
				</div>
			</Transition>
		);
		const request = props.overlays.confirmation.value;
		return <>{layer}{popover && content(popover)}
			{request && <ConfirmDialog request={request} dismiss={() => { props.overlays.confirmation.value = undefined; }} />}
		</>;
	};
}, { props: ["overlays"] });
