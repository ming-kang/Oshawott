import { defineComponent, nextTick, onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from "vue";
import { ATTACHMENT_ACCEPT } from "../lib/attachments.ts";
import type { AttachmentPicker } from "./attachments.ts";
import { t } from "./i18n/index.ts";
import { copyText, iconShapes, type IconName, toast, useAction } from "./ui.ts";

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
	return (
		<svg class="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
			{iconShapes(name).map((shape) => shape.tag === "circle" ? <circle {...shape.attrs} />
				: shape.tag === "rect" ? <rect {...shape.attrs} /> : <path {...shape.attrs} />)}
		</svg>
	);
}

export const CopyButton = defineComponent({
	props: { text: { type: String, required: true } },
	setup(props) {
		const copied = shallowRef(false);
		let timer: ReturnType<typeof setTimeout> | undefined;
		let mounted = true;
		onBeforeUnmount(() => { mounted = false; clearTimeout(timer); });
		const copy = async () => {
			if (!(await copyText(props.text))) return toast(t("copyFailed"), "error");
			if (!mounted) return;
			copied.value = true;
			clearTimeout(timer);
			timer = setTimeout(() => { copied.value = false; }, 1200);
		};
		return () => {
			const label = t(copied.value ? "copied" : "copy");
			return <button class="icon-btn small" type="button" title={label} aria-label={label} onClick={copy}>
				<Icon name={copied.value ? "check" : "copy"} size={14} />
			</button>;
		};
	},
});

export const NameForm = defineComponent({
	props: {
		name: { type: String, required: true }, label: { type: String, required: true }, maxlength: { type: Number, required: true },
		/** How much of the name is selected at first. */
		selected: Number,
		save: { type: Function as PropType<(name: string) => Promise<unknown>>, required: true },
		onClose: { type: Function as PropType<() => void>, required: true },
	},
	setup(props) {
		const draft = shallowRef(props.name);
		const composing = shallowRef(false);
		const { pending, run } = useAction();
		const input = shallowRef<HTMLInputElement>();
		onMounted(() => { input.value?.focus(); input.value?.setSelectionRange(0, props.selected ?? props.name.length); });
		const save = async () => {
			if (composing.value || pending.value) return;
			await run(async () => {
				if (draft.value.trim() !== props.name) await props.save(draft.value.trim());
				props.onClose();
			});
			await nextTick();
			input.value?.focus();
		};
		return () => (
			<form class="rename-form" tabindex={-1} aria-label={t("rename")} onKeydown={(event) => {
				if (event.key !== "Escape") return;
				event.stopPropagation();
				if (pending.value || event.isComposing || event.keyCode === 229 || composing.value) return;
				event.preventDefault();
				props.onClose();
			}} onSubmit={(event) => { event.preventDefault(); void save(); }}>
				<input class="input rename-input" type="text" value={draft.value} maxlength={props.maxlength} ref={input} readonly={pending.value} aria-label={props.label}
					onInput={(event) => { draft.value = (event.target as HTMLInputElement).value; }}
					onCompositionstart={() => { composing.value = true; }} onCompositionend={() => { composing.value = false; }} />
				<button class="icon-btn small" type="submit" data-action="save" title={t("save")} aria-label={t("save")} disabled={pending.value}><Icon name="check" size={14} /></button>
				<button class="icon-btn small" type="button" data-action="cancel" title={t("cancel")} aria-label={t("cancel")}
					disabled={pending.value} onClick={props.onClose}><Icon name="x" size={14} /></button>
			</form>
		);
	},
});

export const Mascot = ({ size = 56 }: { size?: number }) => (
	<img class="mascot" src="icons/mascot.svg" width={size} height={size} alt="" draggable={false} aria-hidden="true" />
);

export function Segmented<T extends string>(props: {
	id?: string;
	label: string;
	options: readonly { value: T; label: string; id?: string }[];
	selected: T;
	disabled?: boolean;
	onChoose(value: T, focus: boolean): void;
}) {
	const choose = (value: T, focus: boolean) => props.onChoose(value, focus);
	return (
		<div class="segmented" id={props.id} role="radiogroup" aria-label={props.label}>
			{props.options.map((option, index) => (
				<button
					type="button" role="radio" id={option.id} data-value={option.value} disabled={props.disabled}
					aria-checked={props.selected === option.value} tabindex={props.selected === option.value ? 0 : -1}
					onClick={() => choose(option.value, false)}
					onKeydown={(event) => {
						const last = props.options.length - 1;
						const next = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % props.options.length
							: event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index + last) % props.options.length
								: event.key === "Home" ? 0 : event.key === "End" ? last : -1;
						if (next < 0) return;
						event.preventDefault();
						const buttons = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>("button");
						buttons?.[next]?.focus({ preventScroll: true });
						choose(props.options[next]!.value, true);
					}}
				>{option.label}</button>
			))}
		</div>
	);
}

export const AttachmentTray = defineComponent({
	props: { picker: { type: Object as PropType<AttachmentPicker>, required: true }, id: { type: String, default: "attachment-tray" } },
	setup(props) {
		return () => (props.picker.items.length || props.picker.errors.length) ? (
			<div class="attachment-tray" id={props.id} aria-label={t("attachments.title")}>
				{props.picker.items.map((item) => (
					<div class="attachment-chip" data-attachment-id={item.id} key={item.id}>
						{item.previewUrl
							? <img class="attachment-preview" src={item.previewUrl} alt="" width={36} height={36} />
							: <span class="attachment-file-icon"><Icon name="file" size={17} /></span>}
						<span class="attachment-name" title={item.name}>{item.name}</span>
						<button class="icon-btn small attachment-remove" type="button" title={t("attachments.remove")}
							aria-label={`${t("attachments.remove")}: ${item.name}`} onClick={() => props.picker.remove(item.id)}>
							<Icon name="x" size={13} />
						</button>
					</div>
				))}
				{props.picker.errors.map((error) => (
					<div class="attachment-chip attachment-error" role="alert" key={error.id}>
						<Icon name="alert" size={16} />
						<span class="attachment-chip-copy"><span class="attachment-name">{error.name}</span><span class="attachment-message">{error.message}</span></span>
						<button class="icon-btn small" type="button" title={t("attachments.dismiss")} aria-label={t("attachments.dismiss")}
							onClick={() => props.picker.dismissError(error.id)}><Icon name="x" size={13} /></button>
					</div>
				))}
			</div>
		) : null;
	},
});

export const AttachmentButton = defineComponent({
	props: {
		picker: { type: Object as PropType<AttachmentPicker>, required: true },
		id: { type: String, default: "attach" }, inputId: { type: String, default: "attachment-input" },
		disabled: Boolean,
	},
	setup(props) {
		const input = shallowRef<HTMLInputElement>();
		return () => (
			<>
				<button class="icon-btn attachment-add" id={props.id} type="button" title={t("attachments.add")} aria-label={t("attachments.add")}
					disabled={props.disabled} onClick={() => input.value?.click()}><Icon name="paperclip" size={17} /></button>
				<input class="attachment-input" id={props.inputId} type="file" multiple accept={props.picker.takesAnyFile ? undefined : ATTACHMENT_ACCEPT} hidden ref={input}
					onChange={() => {
						void props.picker.addFiles([...input.value?.files ?? []]);
						if (input.value) input.value.value = "";
					}} />
			</>
		);
	},
});

export const NativeView = defineComponent({
	props: { element: { type: Object as PropType<HTMLElement>, required: true } },
	setup(props) {
		const host = shallowRef<HTMLElement>();
		const attach = (element: HTMLElement | undefined) => {
			if (!host.value) return;
			host.value.replaceChildren(...(element ? [element] : []));
		};
		watch(() => props.element, (element, previous) => {
			previous?.remove();
			attach(element);
		});
		watch(host, () => attach(props.element), { flush: "post" });
		onBeforeUnmount(() => props.element.remove());
		return () => <div class="native-view" ref={host} />;
	},
});
