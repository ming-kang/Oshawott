// The XHR and fetch requests a tab makes during an action, as the debugger or webRequest sees them: each numbered in
// arrival order, so an action's cursor lists those that started after it.
import type { Request } from "../contracts/browser.ts";
import { ext } from "../platform/webext.ts";

type WebRequestApi = NonNullable<typeof ext.webRequest>;

const KEEP_REQUESTS = 200;
/** After an action: requests it started may finish within this long, and the network counts as idle after this quiet. */
const SETTLE_MS = 3_000;
const QUIET_MS = 150;
const LISTED = 5;
const MAX_URL = 200;
/** webRequest watches a tab this long after its last action began; the debugger watches while attached. */
const WATCH_MS = 60_000;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** `at`: when it began, or ended once `done`. */
interface Tracked { seq: number; method: string; url: string; status?: number; error?: string; done: boolean; at: number }

export interface Listed {
	requests?: Request[];
	requestsMore?: boolean;
}

/** One tab's requests, and waiters woken by any change to them (or to whatever else a subclass tracks). */
export class RequestLog {
	seq = 0;
	readonly #requests = new Map<string, Tracked>();
	readonly #waiters = new Set<() => void>();

	notify() {
		for (const waiter of [...this.#waiters]) waiter();
	}

	/** Resolves once `done()` holds — checked now and at each notify — or after `ms`, or when `signal` aborts. */
	until(done: () => boolean, ms: number, signal?: AbortSignal): Promise<void> {
		if (done() || signal?.aborted) return Promise.resolve();
		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				this.#waiters.delete(check);
				signal?.removeEventListener("abort", finish);
				resolve();
			};
			const check = () => { if (done()) finish(); };
			const timer = setTimeout(finish, ms);
			this.#waiters.add(check);
			signal?.addEventListener("abort", finish, { once: true });
		});
	}

	/** A request began; one already known was redirected, and keeps its place. */
	started(id: string, method: string, url: string) {
		const known = this.#requests.get(id);
		if (known) {
			known.url = url;
			return;
		}
		this.#requests.set(id, { seq: ++this.seq, method, url, done: false, at: Date.now() });
		this.#trim();
		this.notify();
	}

	responded(id: string, status: number) {
		const known = this.#requests.get(id);
		if (known) known.status = status;
	}

	finished(id: string, error?: string) {
		const known = this.#requests.get(id);
		if (!known) return;
		known.done = true;
		known.at = Date.now();
		if (error !== undefined) known.error = error;
		this.notify();
	}

	/**
	 * The requests started since `cursor`, once they are done — and the network stayed quiet a moment, counted from
	 * `quietSince` at the earliest — or a few seconds passed, or `stopped()` holds.
	 */
	async settle(cursor: number, stopped: () => boolean, quietSince = Date.now()): Promise<Listed> {
		const deadline = Date.now() + SETTLE_MS;
		while (Date.now() < deadline && !stopped()) {
			if (this.#pendingSince(cursor)) {
				await this.until(() => !this.#pendingSince(cursor) || stopped(), deadline - Date.now());
				continue;
			}
			let last = quietSince;
			for (const request of this.#requests.values()) if (request.seq > cursor) last = Math.max(last, request.at);
			const quiet = last + QUIET_MS - Date.now();
			if (quiet <= 0) break;
			const seen = this.seq;
			await this.until(() => this.seq !== seen || stopped(), Math.min(quiet, deadline - Date.now()));
		}
		const since = [...this.#requests.values()].filter((request) => request.seq > cursor);
		const requests = since.slice(0, LISTED).map(({ method, url, status, error, done }): Request => ({
			method, url: clip(url, MAX_URL),
			...(status === undefined ? {} : { status }),
			...(error === undefined ? {} : { error }),
			...(done ? {} : { pending: true }),
		}));
		return {
			...(requests.length ? { requests } : {}),
			...(since.length > LISTED ? { requestsMore: true } : {}),
		};
	}

	#pendingSince(cursor: number) {
		for (const request of this.#requests.values()) if (request.seq > cursor && !request.done) return true;
		return false;
	}

	#trim() {
		if (this.#requests.size <= KEEP_REQUESTS) return;
		for (const [id, request] of this.#requests) {
			if (this.#requests.size <= KEEP_REQUESTS) break;
			if (request.done) this.#requests.delete(id);
		}
	}
}

interface Watched { readonly log: RequestLog; expiry: ReturnType<typeof setTimeout> }

/** Requests by webRequest, for tabs the debugger does not watch: listened to only while an action's tab is watched. */
export class WebRequests {
	readonly #api: WebRequestApi | undefined;
	readonly #tabs = new Map<number, Watched>();
	readonly #began = (details: { requestId: string; tabId: number; method: string; url: string }) =>
		this.#tabs.get(details.tabId)?.log.started(details.requestId, details.method, details.url);
	readonly #completed = (details: { requestId: string; tabId: number; statusCode: number }) => {
		const log = this.#tabs.get(details.tabId)?.log;
		log?.responded(details.requestId, details.statusCode);
		log?.finished(details.requestId);
	};
	readonly #failed = (details: { requestId: string; tabId: number; error: string }) => {
		const error = /ABORTED/i.test(details.error) ? "canceled" : details.error.replace(/^net::/, "");
		this.#tabs.get(details.tabId)?.log.finished(details.requestId, error);
	};

	constructor(api: WebRequestApi | undefined = ext.webRequest) {
		this.#api = api;
	}

	/** Starts or extends watching the tab; the cursor its next `observe` lists requests after. */
	watch(tabId: number): number | undefined {
		const api = this.#api;
		if (!api) return undefined;
		if (this.#tabs.size === 0) {
			// fetch() counts as xmlhttprequest in both browsers.
			const filter = { urls: ["<all_urls>"], types: ["xmlhttprequest"] };
			api.onBeforeRequest.addListener(this.#began, filter);
			api.onCompleted.addListener(this.#completed, filter);
			api.onErrorOccurred.addListener(this.#failed, filter);
		}
		const watched = this.#tabs.get(tabId);
		if (watched) clearTimeout(watched.expiry);
		const log = watched?.log ?? new RequestLog();
		this.#tabs.set(tabId, { log, expiry: setTimeout(() => this.#forget(tabId), WATCH_MS) });
		return log.seq;
	}

	async observe(tabId: number, cursor: number, quietSince?: number): Promise<Listed> {
		const log = this.#tabs.get(tabId)?.log;
		return log ? log.settle(cursor, () => this.#tabs.get(tabId)?.log !== log, quietSince) : {};
	}

	#forget(tabId: number) {
		this.#tabs.delete(tabId);
		if (this.#tabs.size > 0 || !this.#api) return;
		this.#api.onBeforeRequest.removeListener(this.#began);
		this.#api.onCompleted.removeListener(this.#completed);
		this.#api.onErrorOccurred.removeListener(this.#failed);
	}
}
