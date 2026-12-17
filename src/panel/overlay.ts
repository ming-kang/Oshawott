import { onScopeDispose, shallowRef, type Component, type VNodeChild } from "vue";
import { t } from "./i18n/index.ts";

type OverlayKind = "drawer" | "sheet" | "popover";
type OverlayId = "chats" | "files" | "settings" | "provider" | "model" | "thinking" | "stop" | "chat-actions";

type OverlayPlacement = {
	id: OverlayId;
	kind: OverlayKind;
	anchor: HTMLElement;
	component: Component;
	props?: Record<string, unknown>;
	align?: "end";
	boundary?: HTMLElement;
	/** Stacking popovers float above an open drawer/sheet instead of replacing it. */
	stack?: boolean;
};
/** `resumed` marks a drawer/sheet restored under a closing popover: the host must not re-focus it. */
export type ActiveOverlay = OverlayPlacement & { key: number; resumed?: boolean; guard?: { dirty: () => boolean; saving: () => boolean } };

export type Confirmation = {
	subject: string;
	message: string;
	action: string;
	content?: (pending: boolean) => VNodeChild;
	disabled?: () => boolean;
	run?: () => Promise<unknown>;
	onSuccess?: () => void;
	onCancel?: () => void;
};

export class Overlays {
	readonly confirmation = shallowRef<Confirmation>();
	readonly current = shallowRef<ActiveOverlay>();
	/** The drawer/sheet a popover sits above; kept mounted so closing the popover lands back on it. */
	readonly under = shallowRef<ActiveOverlay>();
	#key = 0;

	readonly #edits = new Set<() => boolean>();

	protectEdit(dirty: () => boolean) {
		this.#edits.add(dirty);
		onScopeDispose(() => this.#edits.delete(dirty));
	}

	hasEdits(except?: () => boolean) {
		return [...this.#edits].some((dirty) => dirty !== except && dirty());
	}

	protectSheet(dirty: () => boolean, saving: () => boolean) {
		const sheet = this.current.value!;
		sheet.guard = { dirty, saving };
		return () => {
			const active = this.current.value;
			if (active?.key !== sheet.key) return false;
			delete active.guard;
			return true;
		};
	}

	confirmDiscard() {
		if (this.confirmation.value) return Promise.resolve(false);
		return new Promise<boolean>((resolve) => {
			this.confirmation.value = {
				subject: t("discard.title"), message: t("discard.message"), action: t("discard.action"),
				onSuccess: () => resolve(true), onCancel: () => resolve(false),
			};
		});
	}

	async leave(dirty: boolean, proceed: () => void | Promise<void>) {
		if (this.confirmation.value || (dirty && !await this.confirmDiscard())) return;
		return proceed();
	}

	leavePage(includeEdits: boolean, proceed: () => void | Promise<void>) {
		const guard = (this.under.value ?? this.current.value)?.guard;
		if (guard?.saving()) return;
		return this.leave(!!guard?.dirty() || (includeEdits && this.hasEdits()), proceed);
	}

	confirm(event: Event, request: Confirmation) {
		if (this.confirmation.value) return;
		// Give the native dialog a focus return target even for pointer activation.
		if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
		this.confirmation.value = request;
	}

	open(placement: OverlayPlacement) {
		if (placement.stack) {
			if (!this.confirmation.value) this.#open(placement);
		} else void this.leavePage(false, () => this.#open(placement));
	}

	#open(placement: OverlayPlacement) {
		const active = this.current.value;
		if (placement.stack && active && active.kind !== "popover") {
			this.under.value = active;
			this.current.value = undefined;
		} else if (placement.stack && active?.kind === "popover") {
			// Replacing a stacked popover keeps the layer underneath it.
			this.current.value = undefined;
			active.anchor.setAttribute("aria-expanded", "false");
		} else {
			this.#close(false);
			// close() may have restored a base layer; it goes away too.
			this.current.value?.anchor.setAttribute("aria-expanded", "false");
			this.current.value = undefined;
		}
		placement.anchor.setAttribute("aria-expanded", "true");
		this.current.value = { ...placement, key: ++this.#key };
	}

	close(restoreFocus = true) {
		const guard = this.current.value?.guard;
		if (!guard?.saving()) void this.leave(!!guard?.dirty(), () => this.#close(restoreFocus));
	}

	leaveChat(changing: boolean, proceed: () => Promise<void>) {
		return this.leavePage(changing, () => {
			this.#close(true);
			return proceed();
		});
	}

	#close(restoreFocus: boolean) {
		const active = this.current.value;
		if (!active) return;
		const under = this.under.value;
		this.under.value = undefined;
		this.current.value = under ? { ...under, resumed: true } : undefined;
		active.anchor.setAttribute("aria-expanded", "false");
		if (restoreFocus && active.anchor.isConnected) active.anchor.focus({ preventScroll: true });
	}

	closeIf(id: OverlayId, restoreFocus = true) {
		if (this.current.value?.id === id) this.close(restoreFocus);
	}
}
