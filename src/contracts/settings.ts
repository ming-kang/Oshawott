import { bool, int, method, nul, obj, oneOf, remote, type Static, str, union } from "../lib/chord.ts";
import { EngineHost } from "./hosts.ts";
import { ChatConfiguration, ModelRef, ThinkingLevel } from "./providers.ts";
import { ToolErrorReport } from "./tool-errors.ts";

export const Preference = oneOf("autoCompaction", "autoRetry", "confirmActions", "nativeInput", "pageCode", "notifications");
export type Preference = Static<typeof Preference>;
export const Preferences = obj({ autoCompaction: bool(), autoRetry: bool(), confirmActions: bool(), nativeInput: bool(), pageCode: bool(), notifications: bool() });
export type Preferences = Static<typeof Preferences>;
export const PREFERENCE_DEFAULTS: Readonly<Preferences> = {
	autoCompaction: true, autoRetry: true, confirmActions: false, nativeInput: true, pageCode: false, notifications: false,
};

export const BusyMode = oneOf("steer", "followUp");
export type BusyMode = Static<typeof BusyMode>;
export const DEFAULT_BUSY_MODE: BusyMode = "steer";

const MAX_INSTRUCTIONS_CHARS = 100_000;

export const Settings = remote("oshawott.settings", {
	version: 3,
	params: {},
	hostAddress: () => EngineHost(),
	state: {
		defaultModel: union([ModelRef, nul()]),
		defaultThinkingLevel: ThinkingLevel,
		busyMode: BusyMode,
		preferences: Preferences,
		instructions: str(),
		toolErrors: int(),
	},
	methods: {
		setDefaultConfiguration: method(ChatConfiguration),
		setBusyMode: method(BusyMode),
		setPreference: method(obj({ key: Preference, enabled: bool() })),
		/** Blank restores the built-in instructions; returns those now in effect. */
		setInstructions: method(obj({ instructions: str({ max: MAX_INSTRUCTIONS_CHARS }) }), str()),
		resetInstructions: method(undefined, str()),
		exportToolErrors: method(undefined, ToolErrorReport),
		clearToolErrors: method(),
	},
});
