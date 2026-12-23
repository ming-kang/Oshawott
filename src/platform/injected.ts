/** What the Broker tells a document's page script before it runs, none of which it could learn by itself. */
export interface InjectedFrame {
	readonly tabId: number;
	readonly frameId: number;
	/** The event a script in the page's own world reports its errors with. */
	readonly errors: string;
	/** What tells this document's refs apart from any other's. */
	readonly refs: string;
}

declare global {
	var __oshawottFrame: InjectedFrame | undefined;
}
