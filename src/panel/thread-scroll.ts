import { nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from "vue";

const AT_END = 24;
const NEAR_END = 72;
const LEAVING_KEYS = new Set(["PageUp", "ArrowUp", "Home"]);

/** Where the reader is in the thread: held at its end until they move away from it. */
export class ThreadScroll {
	readonly scroller = shallowRef<HTMLElement>();
	readonly thread = shallowRef<HTMLElement>();
	readonly jump = shallowRef(false);
	#following = true;
	#gliding = false;
	#pressing = false;

	toBottom(smooth = false) {
		const scroller = this.scroller.value;
		this.#following = true;
		this.#gliding = smooth;
		this.jump.value = false;
		scroller?.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? "smooth" : "auto" });
	}

	/** Runs `load`, which adds entries above the reader, without moving what they are looking at. */
	async hold(load: () => Promise<unknown>) {
		const scroller = this.scroller.value;
		const thread = this.thread.value;
		const height = scroller?.scrollHeight ?? 0;
		const top = scroller?.scrollTop ?? 0;
		await load();
		await nextTick();
		if (scroller && this.thread.value === thread) scroller.scrollTop = top + scroller.scrollHeight - height;
	}

	readonly onScroll = () => {
		const gap = this.#gap();
		if (gap <= AT_END) {
			this.#following = true;
			this.#gliding = false;
			this.jump.value = false;
		} else if (gap > NEAR_END && !this.#gliding) this.#following = false;
		document.body.toggleAttribute("data-scrolled", (this.scroller.value?.scrollTop ?? 0) > 2);
	};

	/** Call during setup of the component that renders the scroller. */
	connect() {
		const listeners = new AbortController();
		onMounted(() => this.#listen(this.scroller.value!, listeners.signal));
		onBeforeUnmount(() => listeners.abort());
		watch(this.thread, (thread, _previous, onCleanup) => {
			if (!thread) return;
			this.toBottom();
			const observer = new ResizeObserver(() => this.#resized());
			observer.observe(thread);
			observer.observe(this.scroller.value!);
			onCleanup(() => observer.disconnect());
		}, { flush: "post" });
	}

	#listen(scroller: HTMLElement, signal: AbortSignal) {
		const passive = { passive: true, signal };
		const leave = () => {
			this.#following = false;
			this.#gliding = false;
		};
		const released = () => { this.#pressing = false; };
		scroller.addEventListener("wheel", (event) => { if (event.deltaY < 0) leave(); }, passive);
		scroller.addEventListener("touchmove", leave, passive);
		scroller.addEventListener("keydown", (event) => {
			if (LEAVING_KEYS.has(event.key) || (event.key === " " && event.shiftKey)) leave();
		}, { signal });
		scroller.addEventListener("pointerdown", (event) => {
			this.#pressing = true;
			if (event.target === scroller) leave();
		}, passive);
		addEventListener("pointerup", released, { signal });
		addEventListener("pointercancel", released, { signal });
	}

	#resized() {
		if (!this.#following) {
			if (this.#gap() >= NEAR_END) this.jump.value = true;
		} else if (!this.#selecting()) this.toBottom();
	}

	#gap() {
		const scroller = this.scroller.value;
		return scroller ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight : 0;
	}

	#selecting() {
		if (this.#pressing) return true;
		const selection = getSelection();
		return Boolean(selection && !selection.isCollapsed && selection.anchorNode && this.scroller.value?.contains(selection.anchorNode));
	}
}
