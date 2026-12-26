import { createModels, type fauxProvider, InMemoryCredentialStore, type MutableModels } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { Browser } from "../../src/contracts/browser.ts";
import { Chat, Chats } from "../../src/contracts/chat.ts";
import { BrokerHost, type Principal, TabHost } from "../../src/contracts/hosts.ts";
import { type Outline, Page } from "../../src/contracts/page.ts";
import { Providers } from "../../src/contracts/providers.ts";
import { Settings } from "../../src/contracts/settings.ts";
import { Workspace } from "../../src/contracts/workspace.ts";
import { type Engine, type EngineOptions, startEngine } from "../../src/engine/engine.ts";
import {
	BACKGROUND_CONTEXT, createHost, defineFacet, type Host, type Implementation, type Link, memoryLinkPair, type Reference,
} from "../../src/lib/chord.ts";
import { portLink } from "../../src/link/port-link.ts";
import { fakePortPair } from "./fake-port.ts";
import { openWorkspace } from "./files.ts";

export const context = BACKGROUND_CONTEXT;
export const ignore = () => {};

type OnError = (error: unknown) => void;
export type BrowserMembers = Implementation<typeof Browser>;
export type PageMembers = Implementation<typeof Page>;
export type ChatsRef = Reference<typeof Chats>;
export type SettingsRef = Reference<typeof Settings>;
export type ProvidersRef = Reference<typeof Providers>;
export type ChatRef = Reference<typeof Chat>;
export type WorkspaceRef = Reference<typeof Workspace>;

const unused = async (): Promise<never> => {
	throw new Error("unused");
};

export function fakeBrowser(overrides: Partial<BrowserMembers> = {}): BrowserMembers {
	return {
		listTabs: async () => [], activeTab: async () => null, getTab: async () => null,
		openTab: unused, adoptTabs: async () => ({ tabs: [] }), navigateTab: unused, activateTab: unused, closeTab: async () => null,
		settle: unused, capture: unused, session: async () => "test-session",
		attach: async () => null, frames: async () => [], siteAccess: async () => null, armWake: async () => null,
		watch: async ({ native }) => (native ? { reason: "unsupported" as const } : {}), input: unused, dialog: async () => null,
		answerDialog: unused, evaluate: unused, releaseNative: async () => null, notify: async () => null, badge: async () => null,
		...overrides,
	};
}

export const blankPage = { url: "https://example.com/", title: "Example" };

export const pageShowing = (...lines: string[]): Outline =>
	({ ...blankPage, viewport: { height: 800, scrollY: 0, scrollHeight: 800 }, lines, elements: [], frames: [], truncated: false });

export function fakePage(overrides: Partial<PageMembers> = {}): PageMembers {
	const performed = async () => ({ detail: "" });
	const done = async () => ({ done: { detail: "" } });
	return {
		outline: async () => pageShowing(),
		inspect: async () => ({ url: blankPage.url, matched: 0, truncated: false, elements: [] }),
		extract: async () => ({ url: blankPage.url, matched: 0, truncated: false, items: [] }),
		describe: async () => ({ role: "button", name: "Buy now" }),
		viewport: async () => ({ width: 1280, height: 800, dpr: 1 }),
		frame: async () => ({ x: 0, y: 0 }),
		wait: async () => ({ ok: true, detail: "" }),
		click: done, hover: done, type: done, press: done, drag: done, scroll: done, select: performed, upload: performed,
		fetch: unused,
		field: async () => ({}),
		begin: async () => null,
		changes: async () => blankPage,
		...overrides,
	};
}

export async function serveBrowser(members = fakeBrowser(), onError: OnError = ignore): Promise<Host<Principal>> {
	const broker = createHost<Principal>({ address: BrokerHost(), principal: { kind: "broker" }, onError });
	await broker.load([{ name: "broker", facet: defineFacet<Principal>((host) => {
		host.serve(Browser, () => members);
	}) }], context);
	return broker;
}

export async function servePage(tabId: number, members: PageMembers, onError: OnError = ignore, frameId = 0): Promise<Host<Principal>> {
	const page = createHost<Principal>({ address: TabHost({ tabId, frameId }), principal: { kind: "tab", tabId }, onError });
	await page.load([{ name: "page", facet: defineFacet<Principal>((host) => {
		host.serve(Page, () => members);
	}) }], context);
	return page;
}

export type LinkPair = () => [Link, Link];
export const portPair: LinkPair = () => {
	const [a, b] = fakePortPair();
	return [portLink(a), portLink(b)];
};

export function linkTo(host: Host<Principal>, pair: LinkPair = memoryLinkPair): Link {
	const [engineEnd, otherEnd] = pair();
	host.accept(otherEnd, { principal: { kind: "engine" } }, context);
	return engineEnd;
}

export function persistentStorage(): MemoryStorage {
	return new Proxy(new MemoryStorage(), {
		get(target, key) {
			if (key === "close") return async () => {};
			const value = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** A chat asks for a title after its first turn, which would take a response scripted for something else. */
function refuseTitles(models: MutableModels) {
	const complete = models.completeSimple.bind(models);
	models.completeSimple = (async (model, request, options) => {
		if (/write a title for the chat list/.test(JSON.stringify(request.messages.at(-1)?.content))) throw new Error("This test gives no titles.");
		return complete(model, request, options);
	}) as typeof models.completeSimple;
}

export async function openEngine(broker: Host<Principal>, options: Partial<EngineOptions> & { pair?: LinkPair; titles?: true } = {}): Promise<Engine> {
	const { pair, titles, ...given } = options;
	const credentials = given.credentials ?? new InMemoryCredentialStore();
	const models = given.models ?? createModels({ credentials });
	if (!titles) refuseTitles(models);
	return startEngine({
		...given,
		credentials,
		storage: given.storage ?? new MemoryStorage(),
		models,
		workspace: given.workspace ?? await openWorkspace(),
		onError: given.onError ?? ignore,
		broker: given.broker ?? (async () => linkTo(broker, pair)),
		tab: given.tab ?? (async () => { throw new Error("no tabs here"); }),
	}, context);
}

export interface Panel {
	readonly host: Host<Principal>;
	readonly chats: ChatsRef;
	readonly settings: SettingsRef;
	readonly providers: ProvidersRef;
	readonly workspace: WorkspaceRef;
	chat(id: number): Promise<ChatRef>;
	close(): Promise<void>;
}

export async function connectPanel(engine: Engine, options: { pair?: LinkPair; onError?: OnError } = {}): Promise<Panel> {
	const host = createHost<Principal>({ onError: options.onError ?? ignore });
	const [panelEnd, engineEnd] = (options.pair ?? memoryLinkPair)();
	engine.acceptPanel(engineEnd, crypto.randomUUID());
	host.connect(panelEnd, { principal: { kind: "engine" } }, context);
	await host.load([], context);
	const [chats, settings, providers, workspace] = [
		await host.get(Chats, {}, context), await host.get(Settings, {}, context), await host.get(Providers, {}, context),
		await host.get(Workspace, {}, context),
	];
	const open = new Set<ChatRef>();
	return {
		host, chats, settings, providers, workspace,
		async chat(id) {
			const chat = await host.get(Chat, { id }, context);
			open.add(chat);
			return chat;
		},
		async close() {
			for (const reference of [...open, chats, settings, providers, workspace]) reference.release();
			await host.close(context);
		},
	};
}

export async function useModel(settings: SettingsRef, faux: ReturnType<typeof fauxProvider>): Promise<void> {
	const model = faux.getModel();
	await settings.setDefaultConfiguration({ model: { provider: model.provider, modelId: model.id } }, context);
}

export async function createNamedChat(chats: ChatsRef, title: string): Promise<number> {
	const id = await chats.createChat({}, context);
	await chats.renameChat({ id, title }, context);
	return id;
}

export function versionSummary(chats: ChatsRef, id: number) {
	const chat = chats.chats.value.find((chat) => chat.versions.some((version) => version.id === id));
	return chat && { ...chat.versions.find((version) => version.id === id)!, title: chat.title, chat };
}
