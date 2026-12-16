// This is the only `runtime.onConnect` receiver: Firefox drops a port when any receiving context unloads,
// and a Chromium offscreen document cannot initiate `tabs.connect`.
import { createModels } from "@earendil-works/pi-ai";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { IndexedDbStorage } from "@earendil-works/pi-durable/storage/indexeddb";
import { Browser } from "../contracts/browser.ts";
import { PORTS } from "../contracts/hosts.ts";
import type { ActArgs } from "../contracts/page.ts";
import { BACKGROUND_CONTEXT, type Context, type Link } from "../lib/chord.ts";
import { type PortLink, portLink } from "../link/port-link.ts";
import { ext, type RuntimePort } from "../platform/webext.ts";
import type { PageToolName } from "../tools/page-tools.ts";

import { Arrivals } from "./arrivals.ts";
import { BROWSER_OAUTH, browserBuiltinProviders } from "./builtin-providers.ts";
import { workerCodemodeSandbox } from "./codemode.ts";
import { IndexedDbCredentialStore } from "./credentials.ts";
import { IndexedDbModelsStore } from "./models-store.ts";
import { type Engine, startEngine } from "./engine.ts";
import { ChatFiles } from "./files.ts";
import { IndexedDbFileBackend } from "./files-idb.ts";
import { using, withPage } from "./tools.ts";

const ATTACH_TIMEOUT_MS = 10_000;
const DEV_ACTIONS = ["click", "type", "select", "press", "hover", "drag", "scroll"] as const;
/** The page tools' error when a page never takes the page script: the browser holds it back until the page can run it. */
const pageLate = (tabId: number) => `The page in tab ${tabId} did not take Oshawott's page script within ${ATTACH_TIMEOUT_MS / 1000} s: ` +
	"it may still be loading, or show a dialog (an alert, confirm or prompt) waiting on an answer. page_dialog answers a " +
	"dialog or says it cannot; otherwise retry shortly, or ask the user to look at the tab.";

const lastError = () => ext.runtime.lastError?.message;

export interface BrowserEngineOptions {
	readonly broker: (context: Context, brokerPorts: Arrivals<"broker">) => Promise<Link>;
}

export async function runEngine(options: BrowserEngineOptions): Promise<Engine> {
	const context = BACKGROUND_CONTEXT;
	const tabs = new Arrivals<number>();
	const brokers = new Arrivals<"broker">();
	let engine: Engine | undefined;
	const panels: { link: PortLink; instance: string }[] = [];
	const extensionPage = (port: RuntimePort, path: string) =>
		port.sender?.id === ext.runtime.id && port.sender.url?.startsWith(ext.runtime.getURL(path)) === true;

	// Registered synchronously, before anything awaits: a port that wakes this document must find its listener.
	ext.runtime.onConnect.addListener((port) => {
		if (port.name === PORTS.tab) {
			const tabId = port.sender?.tab?.id;
			if (tabId === undefined || port.sender?.frameId !== 0) return port.disconnect();
			tabs.arrive(tabId, portLink(port, lastError));
		} else if (port.name === PORTS.panel) {
			if (!extensionPage(port, "panel.html")) return port.disconnect();
			const panel = { link: portLink(port, lastError), instance: port.sender?.documentId ?? crypto.randomUUID() };
			if (engine) engine.acceptPanel(panel.link, panel.instance);
			else panels.push(panel);
		} else if (port.name === PORTS.broker) {
			if (port.sender?.id !== ext.runtime.id || port.sender.tab !== undefined) return port.disconnect();
			brokers.arrive("broker", portLink(port, lastError));
		} else port.disconnect();
	});

	// One Engine per profile: a second document (a restart overlapping the old one) waits for the first to let go.
	await new Promise<void>((acquired) => {
		void navigator.locks.request("oshawott:engine", () => {
			acquired();
			return new Promise(() => {});
		});
	});
	void navigator.storage?.persist?.();

	const credentials = new IndexedDbCredentialStore();
	const modelsStore = new IndexedDbModelsStore();
	const models = createModels({
		credentials,
		modelsStore,
		authContext: { env: async () => undefined, fileExists: async () => false },
	});
	for (const provider of browserBuiltinProviders()) models.setProvider(provider);
	if (__OSHAWOTT_DEV__) {
		const demo = await import("./demo.ts");
		models.setProvider(demo.demoProvider());
		models.setProvider(demo.demoAccountProvider());
	}

	const sandbox = workerCodemodeSandbox(new URL("codemode-worker.js", location.href));
	const files = await IndexedDbFileBackend.open();
	engine = await startEngine(
		{
			storage: await IndexedDbStorage.open("oshawott"),
			models,
			credentials,
			modelsStore,
			oauth: BROWSER_OAUTH,
			files,
			broker: (ctx) => options.broker(ctx, brokers),
			tab: (tabId, ctx) =>
				tabs.obtain(tabId, ATTACH_TIMEOUT_MS, ctx, () =>
					using(engine!.host, Browser, {}, ctx, (browser) => browser.attach({ tabId }, ctx)), pageLate(tabId)),
			extensions: [createCodemodeExtension({ sandbox })],
		},
		context,
	);
	for (const panel of panels.splice(0)) engine.acceptPanel(panel.link, panel.instance);

	if (__OSHAWOTT_DEV__) {
		const started = engine;
		(globalThis as { oshawott?: unknown }).oshawott = {
			engine: started,
			codemode: (code: string) => sandbox.execute(code),
			files: (chat: number) => new ChatFiles(files, chat),
			page: (tabId: number, tool: PageToolName | "upload" | "act" | "field", args: Record<string, unknown>) => {
				// A dev caller's args cross contexts as JSON: upload's bytes arrive as plain data the link can't pack.
				if (tool === "upload")
					for (const file of (args as { files: { data: unknown }[] }).files)
						file.data = file.data instanceof Uint8Array ? file.data : new Uint8Array(Array.isArray(file.data) ? file.data : Object.values(file.data as object));
				// An action tool's name acts with page events, as its tool does without native input.
				const action = DEV_ACTIONS.find((each) => tool === `page_${each}`);
				return withPage(started.host, tabId, context, async (page) => action
					? (await page.act({ ...args, action } as ActArgs, context)).done
					: (page[tool as keyof typeof page] as unknown as (args: unknown, context: Context) => Promise<unknown>).call(page, args, context));
			},
			browser: (method: string, args: Record<string, unknown>) => using(started.host, Browser, {}, context, (browser) =>
				((browser as unknown as Record<string, (args: unknown, context: Context) => Promise<unknown>>)[method]!).call(browser, args, context)),
		};
	}
	return engine;
}
