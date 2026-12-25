import { Page, PAGE_LINK_LIMITS } from "../contracts/page.ts";
import { PORTS, type Principal, TabHost } from "../contracts/hosts.ts";
import { BACKGROUND_CONTEXT, createHost, defineFacet } from "../lib/chord.ts";
import { type PortLink, portLink } from "../link/port-link.ts";
import type { InjectedFrame } from "../platform/injected.ts";
import { ext } from "../platform/webext.ts";
import { click, hover } from "./click.ts";
import { drag } from "./drag.ts";
import { requestSite } from "./fetch.ts";
import { field, press, select, typeText, upload } from "./fields.ts";
import { frame } from "./frames.ts";
import { describe, extract, inspect, outlineOf, viewport } from "./read.ts";
import { Receipts } from "./receipts.ts";
import { scroll } from "./scroll.ts";
import { wait } from "./wait.ts";

declare global {
	var __oshawottPage: { connect(): void } | undefined;
}

const context = BACKGROUND_CONTEXT;

async function start({ tabId, frameId, errorEvent }: InjectedFrame) {
	const receipts = new Receipts();
	receipts.watchErrors(errorEvent);
	const host = createHost<Principal>({
		address: TabHost({ tabId, frameId }),
		principal: { kind: "tab", tabId },
		onError: (error) => console.debug("[oshawott page]", error),
	});
	await host.load(
		[
			{
				name: "oshawott.page",
				facet: defineFacet<Principal>((self) => {
					self.serve(Page, (_params, principal) => {
						if (principal.kind !== "engine") throw new Error("Only the Engine uses page tools.");
						return {
							outline: async (args) => outlineOf(args),
							inspect: async (args) => inspect(args),
							extract: async (args) => extract(args),
							describe: async (spot) => describe(spot),
							viewport: async () => viewport(),
							frame,
							wait,
							click: receipts.track(click),
							hover: receipts.track(hover),
							type: receipts.track(typeText),
							press: receipts.track(press),
							drag: receipts.track(drag),
							scroll: receipts.track(scroll),
							select: receipts.track(select),
							upload: receipts.track(upload),
							fetch: requestSite,
							field: async (args) => field(args),
							begin: receipts.track(() => null),
							changes: (args) => receipts.changes(args),
						};
					});
				}),
			},
		],
		context,
	);
	let link: PortLink | undefined;
	const connect = () => {
		link?.close();
		const port = ext.runtime.connect({ name: PORTS.tab });
		link = portLink(port, () => ext.runtime.lastError?.message);
		host.accept(link, { principal: { kind: "engine" }, limits: PAGE_LINK_LIMITS }, context);
	};
	// A document entering the back-forward cache is frozen but, in Firefox, keeps its port: the Engine would keep calling
	// it until the link times out.
	addEventListener("pagehide", (event) => {
		const entersBackForwardCache = event.persisted;
		if (entersBackForwardCache) link?.close();
	});
	globalThis.__oshawottPage = { connect };
	connect();
}

if (globalThis.__oshawottPage) globalThis.__oshawottPage.connect();
else if (globalThis.__oshawottFrame) void start(globalThis.__oshawottFrame);
