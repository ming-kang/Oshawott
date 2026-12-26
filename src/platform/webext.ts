export interface WebExtEvent<L extends (...args: never[]) => unknown> {
	addListener(listener: L): void;
	removeListener(listener: L): void;
}

interface MessageSender {
	readonly id?: string;
	readonly url?: string;
	readonly tab?: TabInfo;
	readonly frameId?: number;
	readonly documentId?: string;
}

export interface RuntimePort {
	readonly name: string;
	readonly sender?: MessageSender;
	/** Firefox sets it before `onDisconnect`; Chromium uses `runtime.lastError` instead. */
	readonly error?: { readonly message: string } | null;
	postMessage(message: unknown): void;
	disconnect(): void;
	readonly onMessage: WebExtEvent<(message: unknown, port: RuntimePort) => void>;
	readonly onDisconnect: WebExtEvent<(port: RuntimePort) => void>;
}

export interface TabInfo {
	readonly id?: number;
	readonly windowId?: number;
	readonly url?: string;
	readonly title?: string;
	readonly active?: boolean;
	readonly status?: string;
	readonly favIconUrl?: string;
	readonly lastAccessed?: number;
	readonly openerTabId?: number;
	readonly mutedInfo?: { readonly muted: boolean; readonly extensionId?: string };
}

interface WebRequestEvent<D> {
	addListener(listener: (details: D) => void, filter: { urls: string[]; types?: string[] }): void;
	removeListener(listener: (details: D) => void): void;
}

interface RequestDetails {
	readonly requestId: string;
	readonly tabId: number;
	readonly method: string;
	readonly url: string;
}

interface StorageArea {
	get(keys: string): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
	remove(keys: string): Promise<void>;
	readonly onChanged: WebExtEvent<(changes: Record<string, { readonly newValue?: unknown }>) => void>;
}

export interface Debuggee {
	readonly tabId?: number;
}

interface WebExt {
	readonly permissions: {
		contains(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
		request(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
		readonly onAdded: WebExtEvent<(permissions: { origins?: string[]; permissions?: string[] }) => void>;
		readonly onRemoved: WebExtEvent<(permissions: { origins?: string[]; permissions?: string[] }) => void>;
	};
	readonly runtime: {
		readonly id: string;
		readonly lastError?: { readonly message?: string };
		getURL(path: string): string;
		getManifest(): { readonly version: string; readonly manifest_version: number; readonly name: string };
		connect(info: { name: string }): RuntimePort;
		sendMessage(message: unknown): Promise<unknown>;
		getContexts?(filter: { contextTypes: string[]; documentUrls?: string[] }): Promise<readonly unknown[]>;
		readonly onConnect: WebExtEvent<(port: RuntimePort) => void>;
		readonly onMessage: WebExtEvent<
			(message: unknown, sender: MessageSender, sendResponse: (response: unknown) => void) => boolean | undefined | Promise<unknown>
		>;
		readonly onStartup: WebExtEvent<() => void>;
		readonly onInstalled: WebExtEvent<(details: { reason: string }) => void>;
	};
	readonly tabs: {
		query(query: { active?: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean; windowId?: number }): Promise<TabInfo[]>;
		get(tabId: number): Promise<TabInfo>;
		create(properties: { url: string; active?: boolean }): Promise<TabInfo>;
		goBack(tabId: number): Promise<void>;
		goForward(tabId: number): Promise<void>;
		reload(tabId: number, properties?: { bypassCache?: boolean }): Promise<void>;
		update(tabId: number, properties: { url?: string; active?: boolean; muted?: boolean }): Promise<TabInfo>;
		remove(tabId: number): Promise<void>;
		captureVisibleTab?(windowId: number, options: { format?: string; quality?: number }): Promise<string>;
		/** Firefox only: captures a tab by id, in the background too. */
		captureTab?(tabId: number, options: { format?: string; quality?: number }): Promise<string>;
		group?(options: { groupId?: number; tabIds: number | number[]; createProperties?: { windowId?: number } }): Promise<number>;
		readonly onRemoved: WebExtEvent<(tabId: number) => void>;
		readonly onActivated: WebExtEvent<(info: { tabId: number; windowId: number }) => void>;
		readonly onUpdated: WebExtEvent<(tabId: number, change: { status?: string; url?: string }, tab: TabInfo) => void>;
	};
	readonly windows: {
		getCurrent(): Promise<{ readonly id?: number }>;
		getLastFocused(options?: { windowTypes?: string[] }): Promise<{ readonly id?: number }>;
		update(windowId: number, properties: { focused?: boolean }): Promise<unknown>;
	};
	readonly contextMenus: {
		create(properties: { id: string; title: string; contexts: string[] }): unknown;
		removeAll(): Promise<void>;
		readonly onClicked: WebExtEvent<(info: { menuItemId: string | number; selectionText?: string; pageUrl?: string; frameUrl?: string }, tab?: TabInfo) => void>;
	};
	/** Absent until the user allows notifications. */
	readonly notifications?: {
		create(id: string, options: { type: "basic"; iconUrl: string; title: string; message: string }): Promise<string>;
		clear(id: string): Promise<boolean>;
		readonly onClicked: WebExtEvent<(id: string) => void>;
	};
	readonly tabGroups?: {
		update(groupId: number, properties: { title?: string; color?: string }): Promise<unknown>;
	};
	readonly storage: {
		readonly local: StorageArea;
		/** In-memory per browser session: survives extension restarts, not browser restarts. */
		readonly session: StorageArea;
	};
	readonly scripting: {
		executeScript(injection: {
			target: { tabId: number; frameIds?: number[]; allFrames?: boolean };
			/** Without waiting for the document to load. */
			injectImmediately?: boolean;
			files?: string[];
			func?: (...args: any[]) => unknown;
			args?: unknown[];
			world?: "ISOLATED" | "MAIN";
		}): Promise<{ frameId?: number; result?: unknown }[]>;
	};
	readonly alarms: {
		create(name: string, info: { when: number }): Promise<void> | void;
		clear(name: string): Promise<boolean>;
		readonly onAlarm: WebExtEvent<(alarm: { readonly name: string }) => void>;
	};
	readonly action: {
		readonly onClicked: WebExtEvent<(tab: TabInfo) => void>;
		setBadgeText(details: { text: string }): Promise<void>;
		setBadgeBackgroundColor(details: { color: string }): Promise<void>;
	};
	readonly webRequest?: {
		readonly onBeforeRequest: WebRequestEvent<RequestDetails>;
		readonly onCompleted: WebRequestEvent<RequestDetails & { readonly statusCode: number }>;
		readonly onErrorOccurred: WebRequestEvent<RequestDetails & { readonly error: string }>;
	};
	readonly webNavigation: {
		readonly onCreatedNavigationTarget: WebExtEvent<(details: { readonly sourceTabId: number; readonly tabId: number }) => void>;
	};
	/** Chromium only: the DevTools protocol on a tab. Attaching shows the browser's "started debugging" bar. */
	readonly debugger?: {
		attach(target: Debuggee, version: string): Promise<void>;
		detach(target: Debuggee): Promise<void>;
		sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>;
		readonly onEvent: WebExtEvent<(source: Debuggee, method: string, params?: unknown) => void>;
		readonly onDetach: WebExtEvent<(source: Debuggee, reason: string) => void>;
	};
	/** Chromium only. */
	readonly offscreen?: {
		createDocument(parameters: { url: string; reasons: string[]; justification: string }): Promise<void>;
	};
	/** Chromium only. */
	readonly sidePanel?: {
		setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
		open(options: { windowId: number }): Promise<void>;
	};
	/** Firefox only. */
	readonly sidebarAction?: {
		open(): Promise<void>;
		toggle?(): Promise<void>;
	};
}

const scope = globalThis as unknown as { browser?: WebExt; chrome?: WebExt };

export const ext: WebExt = (scope.browser ?? scope.chrome) as WebExt;
