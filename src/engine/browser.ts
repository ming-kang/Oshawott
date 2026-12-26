// This is the only `runtime.onConnect` receiver: Firefox drops a port when any receiving context unloads,
// and a Chromium offscreen document cannot initiate `tabs.connect`.
import { createModels } from "@earendil-works/pi-ai";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { IndexedDbStorage } from "@earendil-works/pi-durable/storage/indexeddb";
import { PORTS } from "../contracts/hosts.ts";
import { BACKGROUND_CONTEXT, type Context, type Link } from "../lib/chord.ts";
import { ContentStore } from "../lib/content-store.ts";
import { type PortLink, portLink } from "../link/port-link.ts";
import { ext, type RuntimePort } from "../platform/webext.ts";
import { Arrivals } from "./arrivals.ts";
import { BROWSER_OAUTH, updatingBuiltinProviders } from "./builtin-providers.ts";
import { scriptRuntimeExtension, sleepGlobal, workerCodemodeSandbox } from "./codemode.ts";
import { IndexedDbCredentialStore } from "./credentials.ts";
import { IndexedDbModelsStore } from "./models-store.ts";
import { type Engine, startEngine } from "./engine.ts";
import { workerPdfReader } from "./pdf/reader.ts";
import { type FrameId, withBrowser, withPage } from "./remotes.ts";
import { createShell, workerRunner } from "./shell/shell.ts";
import { ChatFiles } from "./workspace/chat-files.ts";
import { Workspace } from "./workspace/workspace.ts";

const ATTACH_TIMEOUT_MS = 10_000;
const SCRIPT_ONLY_TOOL_DECLARATION_TOKENS = 1000;
const pageLate = (tabId: number) => `The page in tab ${tabId} did not take Oshawott's page script within ${ATTACH_TIMEOUT_MS / 1000} s: ` +
	"it may still be loading, or show a dialog (an alert, confirm or prompt) waiting on an answer. page_dialog answers a " +
	"dialog or says it cannot; otherwise retry shortly, or ask the user to look at the tab.";

const lastError = () => ext.runtime.lastError?.message;

interface BrowserEngineOptions {
	readonly broker: (context: Context, brokerPorts: Arrivals<"broker">) => Promise<Link>;
}

function holdEngineLock(): Promise<void> {
	const untilDocumentUnloads = new Promise<never>(() => {});
	return new Promise((acquired) => {
		void navigator.locks.request("oshawott:engine", () => {
			acquired();
			return untilDocumentUnloads;
		});
	});
}

export async function runEngine(options: BrowserEngineOptions): Promise<Engine> {
	const context = BACKGROUND_CONTEXT;
	const tabs = new Arrivals<string>();
	const frameKey = ({ tabId, frameId }: FrameId) => `${tabId}:${frameId}`;
	const brokers = new Arrivals<"broker">();
	let engine: Engine | undefined;
	const panels: { link: PortLink; instance: string }[] = [];
	const extensionPage = (port: RuntimePort, path: string) =>
		port.sender?.id === ext.runtime.id && port.sender.url?.startsWith(ext.runtime.getURL(path)) === true;

	// Registered synchronously, before anything awaits: a port that wakes this document must find its listener.
	ext.runtime.onConnect.addListener((port) => {
		if (port.name === PORTS.tab) {
			const { tab, frameId } = port.sender ?? {};
			if (tab?.id === undefined || frameId === undefined) return port.disconnect();
			tabs.arrive(frameKey({ tabId: tab.id, frameId }), portLink(port, lastError));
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

	await holdEngineLock();
	// Firefox caps an origin at 10 GiB until its storage is persistent.
	await navigator.storage.persist().catch(() => false);

	const credentials = new IndexedDbCredentialStore();
	const modelsStore = new IndexedDbModelsStore();
	const models = createModels({
		credentials,
		modelsStore,
		authContext: { env: async () => undefined, fileExists: async () => false },
	});
	for (const provider of updatingBuiltinProviders()) models.setProvider(provider);
	if (__OSHAWOTT_DEV__) {
		const demo = await import("./demo.ts");
		models.setProvider(demo.demoProvider());
		models.setProvider(demo.demoAccountProvider());
	}

	const sandbox = workerCodemodeSandbox(new URL("codemode-worker.js", location.href));
	const shell = createShell(workerRunner(new URL("bash-worker.js", location.href)));
	const readPdf = workerPdfReader(new URL("pdf-worker.js", location.href));
	const workspace = await Workspace.open({ content: await ContentStore.open() });
	engine = await startEngine(
		{
			storage: await IndexedDbStorage.open("oshawott"),
			models,
			credentials,
			modelsStore,
			oauth: BROWSER_OAUTH,
			workspace,
			shell,
			readPdf,
			legacyFiles: "oshawott-files",
			broker: (ctx) => options.broker(ctx, brokers),
			tab: (frame, ctx) =>
				tabs.obtain(frameKey(frame), ATTACH_TIMEOUT_MS, ctx, () =>
					withBrowser(engine!.host, ctx, (browser) => browser.attach(frame, ctx)), pageLate(frame.tabId)),
			extensions: [
				createCodemodeExtension({ sandbox, inlineBudget: SCRIPT_ONLY_TOOL_DECLARATION_TOKENS, models: false, globals: [sleepGlobal] }),
				scriptRuntimeExtension(),
			],
		},
		context,
	);
	for (const panel of panels.splice(0)) engine.acceptPanel(panel.link, panel.instance);

	if (__OSHAWOTT_DEV__) {
		const { host } = engine;
		const invoke = (remote: object, method: string, args: unknown) =>
			(remote as Record<string, (args: unknown, context: Context) => Promise<unknown>>)[method]!.call(remote, args, context);
		(globalThis as { oshawott?: unknown }).oshawott = {
			engine,
			codemode: (code: string) => sandbox.execute(code),
			pdf: (data: number[]) => readPdf({ data: new Uint8Array(data), from: 1, maxChars: 1_000 }),
			files: (chat: number) => new ChatFiles({ workspace, chat, shell }),
			page: (tabId: number, method: string, args: { files?: { data: unknown }[] }, frameId = 0) => {
				for (const file of args.files ?? []) file.data = new Uint8Array(Object.values(file.data as object));
				return withPage(host, { tabId, frameId }, context, (page) => invoke(page, method, args));
			},
			browser: (method: string, args: object) => withBrowser(host, context, (browser) => invoke(browser, method, args)),
		};
	}
	return engine;
}
