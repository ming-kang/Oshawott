import { hostKind, int } from "../lib/chord.ts";

export const EngineHost = hostKind("oshawott.engine");
export const BrokerHost = hostKind("oshawott.broker");
/** The page script of one document of a tab: the page itself is frame 0. */
export const TabHost = hostKind("oshawott.tab", { tabId: int(), frameId: int() });

/** Link-authenticated caller identity; callers do not assert it themselves. */
export type Principal =
	| { readonly kind: "engine" }
	| { readonly kind: "broker" }
	| { readonly kind: "panel"; readonly instance: string }
	| { readonly kind: "tab"; readonly tabId: number };

export const PORTS = {
	broker: "oshawott:broker",
	tab: "oshawott:tab",
	panel: "oshawott:panel",
} as const;

export const MESSAGES = {
	ensureEngine: "oshawott:ensure-engine",
	wakeBroker: "oshawott:wake-broker",
} as const;
