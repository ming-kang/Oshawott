import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { ApprovalView } from "../contracts/chat.ts";
import type { Context } from "../lib/chord.ts";
import type { BrowserCall } from "./browser-tools/call.ts";

/** What a tool call needs permission for; policy maps each capability to its default rule. */
export type Capability =
	| "page:act"
	| "page:dialog"
	| "tab:open"
	| "tab:navigate"
	| "tab:close-owned"
	| "tab:close-foreign"
	| "page:fetch-post"
	| "net:fetch-write"
	| "page:code"
	| "user:handoff";

type PolicyRule = "ask-confirm" | "always-ask";

const POLICY: Record<Capability, PolicyRule> = {
	"page:act": "ask-confirm",
	"page:dialog": "ask-confirm",
	"tab:open": "ask-confirm",
	"tab:navigate": "ask-confirm",
	"tab:close-owned": "ask-confirm",
	"tab:close-foreign": "always-ask",
	"page:fetch-post": "ask-confirm",
	"net:fetch-write": "ask-confirm",
	"page:code": "always-ask",
	"user:handoff": "always-ask",
};

export function policyAction(capability: Capability, confirmActions: boolean): "allow" | "ask" {
	const rule = POLICY[capability];
	return rule === "always-ask" || confirmActions ? "ask" : "allow";
}

/** What the user is asked to approve for one call, and the place that must not change while they decide. */
export interface PermissionSpec {
	readonly capability: Capability;
	readonly target: string;
	readonly site: string;
	readonly place: string;
	readonly code?: string;
	readonly sends?: string;
	readonly handoff?: ApprovalView["handoff"];
}

export interface PermissionEnv {
	readonly call: BrowserCall;
	readonly context: Context;
}

export type PermissionRule<TArgs = Record<string, unknown>> = (args: TArgs, env: PermissionEnv) => PermissionSpec | null | Promise<PermissionSpec | null>;

const RULE = Symbol("oshawott.permission");

/** Attaches a permission declaration to a tool. Survives object spread in wrappers such as `forgiving`. */
export function permissionTool<T extends ToolRegistration>(tool: T, rule: PermissionRule<Parameters<T["execute"]>[0]>): T {
	return { ...tool, [RULE]: rule } as T;
}

export function permissionRuleOf(tool: ToolRegistration): PermissionRule | undefined {
	return (tool as ToolRegistration & { [RULE]?: PermissionRule })[RULE];
}
