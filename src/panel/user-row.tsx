import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from "vue";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { isImageAttachment, type AttachmentRef } from "../lib/attachments.ts";
import { BACKGROUND_CONTEXT } from "../lib/chord.ts";
import { userInput } from "../lib/user-message.ts";
import { CopyButton, Icon } from "./components.tsx";
import type { PanelController } from "./controller.ts";
import { t } from "./i18n/index.ts";
import { splitMentions } from "./mentions.ts";
import { showTab } from "./tab.ts";
import { toast, useAction } from "./ui.ts";
import type { VersionSwitch } from "./versions.ts";

const UserAttachment = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true },
		attachment: { type: Object as PropType<AttachmentRef>, required: true }, native: { type: Object as PropType<ImageContent> },
	},
	setup(props) {
		const { controller } = props;
		const preview = shallowRef(props.native ? `data:${props.native.mimeType};base64,${props.native.data}` : "");
		const failed = shallowRef(false);
		const { pending, run } = useAction();
		let objectUrl: string | undefined;
		let disposed = false;
		if (isImageAttachment(props.attachment) && !props.native) {
			void (async () => {
				const file = await controller.session.opened.openFile({ path: props.attachment.path }, BACKGROUND_CONTEXT);
				if (!file) throw new Error(t("problem.missingFile", props.attachment.name));
				const blob = await controller.workspace.blob(file);
				if (disposed) return;
				objectUrl = URL.createObjectURL(blob.slice(0, blob.size, props.attachment.mimeType));
				preview.value = objectUrl;
			})().catch(() => { failed.value = true; });
		}
		onBeforeUnmount(() => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); });
		return () => (
			<button class={{ "user-attachment": true, image: isImageAttachment(props.attachment), failed: failed.value }} type="button"
				data-path={props.attachment.path} title={`${t("workspace.preview")}: ${props.attachment.name}`} disabled={pending.value}
				onClick={(event) => {
					const anchor = event.currentTarget as HTMLElement;
					void run(() => controller.openChatFile(props.attachment.path, "open", anchor));
				}}>
				{preview.value ? <img class="user-attachment-preview" src={preview.value} alt="" />
					: failed.value ? <Icon name="alert" size={17} /> : isImageAttachment(props.attachment) ? <span class="attachment-loading"><span class="spinner" /></span> : <Icon name="file" size={18} />}
				<span class="attachment-name">{props.attachment.name}</span>
			</button>
		);
	},
});

const UserText = defineComponent({
	props: { text: { type: String, required: true } },
	setup(props) {
		const parts = computed(() => splitMentions(props.text));
		const body = shallowRef<HTMLElement>();
		const long = shallowRef(false);
		const open = shallowRef(false);
		const measure = () => {
			const element = body.value;
			if (element && !open.value) long.value = element.scrollHeight > element.clientHeight + 1;
		};
		const observer = new ResizeObserver(measure);
		// Folding text that now fits changes no size, so the observer would not report it.
		watch(open, measure, { flush: "post" });
		onMounted(() => observer.observe(body.value!));
		onBeforeUnmount(() => observer.disconnect());
		return () => (
			<>
				<div class="user-text" data-fold={open.value ? undefined : long.value ? "long" : "short"} ref={body}
					onFocusin={(event) => { if (long.value && (event.target as Element).matches(":focus-visible")) open.value = true; }}>{parts.value.map(({ text, path, folder, tabId }) => tabId !== undefined
					? <button class="mention" type="button" onClick={() => void showTab(tabId).catch(() => toast(t("tab.gone"), "error"))}>{text}</button>
					: path === undefined ? text
					: <span data-file={path}><button class="mention" type="button" data-file-action={folder ? "folder" : "open"} title={path}>{text}</button></span>)}</div>
				{long.value && <button class="user-text-toggle" type="button" aria-expanded={open.value} onClick={() => { open.value = !open.value; }}>
					{t(open.value ? "msg.showLess" : "msg.showAll")}<Icon name="chevron" size={14} />
				</button>}
			</>
		);
	},
});

export const UserRow = defineComponent({
	props: {
		controller: { type: Object as PropType<PanelController>, required: true }, entry: { type: Object as PropType<EntryRecord>, required: true },
		versions: { type: Object as PropType<VersionSwitch> },
	},
	setup(props) {
		const editing = shallowRef(false);
		const draft = shallowRef("");
		const composing = shallowRef(false);
		const { pending, run } = useAction();
		const area = shallowRef<HTMLTextAreaElement>();
		let original = "";
		const dirty = () => editing.value && draft.value !== original;
		props.controller.overlays.protectEdit(dirty);
		const trigger = shallowRef<HTMLButtonElement>();
		const cancel = () => void props.controller.overlays.leave(dirty(), () => {
			editing.value = false;
			void nextTick(() => trigger.value?.focus({ preventScroll: true }));
		});
		const resize = () => {
			const element = area.value;
			if (!element) return;
			element.style.height = "auto";
			element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
		};
		watch(editing, async (active) => {
			if (!active) return;
			await nextTick();
			area.value?.focus();
			resize();
		});
		const send = async (attachments: readonly AttachmentRef[]) => {
			if (!draft.value.trim() && !attachments.length) return;
			await run(async () => {
				if (await props.controller.fork(props.entry.id, draft.value.trim(), dirty) !== undefined) editing.value = false;
			});
		};
		return () => {
			const message = props.entry.model?.[0];
			if (message?.role !== "user") return null;
			const { text, attachments } = userInput(props.entry, message.content);
			const images = typeof message.content === "string" ? [] : message.content.filter((block) => block.type === "image");
			let imageIndex = 0;
			const referenced = attachments.map((attachment) => ({ attachment, native: isImageAttachment(attachment) ? images[imageIndex++] : undefined }));
			const disabled = pending.value || props.controller.store.forking.value;
			const versions = props.versions;
			const slot = versions && `${versions.slot.version}:${versions.slot.entry}`;
			const arrow = (offset: -1 | 1) => {
				const target = versions?.targets[versions.index + offset];
				const label = t(offset < 0 ? "msg.previousVersion" : "msg.nextVersion");
				const action = offset < 0 ? "previous-version" : "next-version";
				return <button class="icon-btn small" type="button" data-action={action}
					title={label} aria-label={label} disabled={target === undefined || props.controller.store.reconnecting.value}
					onClick={async (event) => {
						if (target === undefined) return;
						const focused = document.activeElement === event.currentTarget;
						const { controller } = props;
						await controller.selectVersion(target);
						await nextTick();
						if (!focused || document.activeElement !== document.body || controller.session.id !== target) return;
						const group = controller.scroll.thread.value?.querySelector(`[data-slot="${slot}"]`);
						const same = group?.querySelector<HTMLButtonElement>(`[data-action="${action}"]:enabled`);
						(same ?? group?.querySelector<HTMLButtonElement>("button:enabled"))?.focus();
					}}><Icon name="chevron" size={16} /></button>;
			};
			return (
				<div class={{ "msg user": true, editing: editing.value }}>
					{editing.value ? (
						<div class="user-edit">
							<textarea class="user-edit-text" rows={1} ref={area} value={draft.value} disabled={disabled}
								aria-label={t("msg.edit")} maxlength={1_000_000}
								onInput={(event) => { draft.value = (event.target as HTMLTextAreaElement).value; resize(); }}
								onCompositionstart={() => { composing.value = true; }}
								onCompositionend={() => { composing.value = false; }}
								onKeydown={(event) => {
									if (event.isComposing || event.keyCode === 229 || composing.value) return;
									if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(attachments); }
									else if (event.key === "Escape" && !props.controller.overlays.current.value) { event.preventDefault(); event.stopPropagation(); cancel(); }
								}} />
							{attachments.length > 0 && <div class="user-edit-attachments">
								{attachments.map((attachment) => (
									<span class="queue-attachment" data-path={attachment.path} key={attachment.path}>
										<Icon name={isImageAttachment(attachment) ? "eye" : "file"} size={12} /><span>{attachment.name}</span>
									</span>
								))}
							</div>}
							<div class="user-edit-actions">
								<button class="btn small ghost user-edit-cancel" type="button" disabled={disabled}
									onClick={cancel}>{t("cancel")}</button>
								<button class="btn small primary user-edit-send" type="button" disabled={disabled || !props.controller.store.ready.value || (!draft.value.trim() && !attachments.length)}
									onClick={() => void send(attachments)}>{t("composer.send")}</button>
							</div>
						</div>
					) : (
						<>
							<div class="bubble">
								{text && <UserText text={text} />}
								{referenced.length > 0 && <div class="user-attachments">{referenced.map(({ attachment, native }) => (
									<UserAttachment controller={props.controller} attachment={attachment} native={native} key={attachment.path} />
								))}</div>}
								{images.slice(attachments.filter(isImageAttachment).length).map((image) => <img class="user-image" src={`data:${image.mimeType};base64,${image.data}`} alt={t("attachments.title")} />)}
							</div>
							<div class={{ "msg-actions": true, versioned: !!versions }}>
								{versions && <span class="version-switch" data-slot={slot} role="group" aria-label={t("msg.version", versions.index + 1, versions.targets.length)}>
									{arrow(-1)}<span aria-hidden="true">{versions.index + 1}/{versions.targets.length}</span>{arrow(1)}
								</span>}
								<CopyButton text={text} />
								<button class="icon-btn small" data-action="edit" ref={trigger} type="button" title={t("msg.edit")} aria-label={t("msg.edit")}
									disabled={props.controller.store.forking.value}
									onClick={() => { original = draft.value = text; editing.value = true; }}><Icon name="compose" size={14} /></button>
							</div>
						</>
					)}
				</div>
			);
		};
	},
});
