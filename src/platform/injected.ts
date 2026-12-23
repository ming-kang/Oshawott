export interface InjectedFrame {
	readonly tabId: number;
	readonly frameId: number;
	readonly errorEvent: string;
	readonly refPrefix: string;
}

declare global {
	var __oshawottFrame: InjectedFrame | undefined;
}
