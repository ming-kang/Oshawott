import { hostKind, int } from "../lib/chord.ts";

export const EngineHost = hostKind("oshawott.engine");
export const BrokerHost = hostKind("oshawott.broker");
export const TabHost = hostKind("oshawott.tab", { tabId: int(), frameId: int() });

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
