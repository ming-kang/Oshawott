export interface FenceEnricher {
	readonly maxLength: number;
	render(host: FenceHost): (() => void) | void;
}

export interface FenceHost {
	readonly source: string;
	readonly target: HTMLElement;
	reveal(): void;
	revert(failed?: boolean): void;
	stale(): boolean;
}

const fences = new Map<string, FenceEnricher>();

export function fenceLanguage(language: string): string {
	return language.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
}

export function registerFence(language: string, enricher: FenceEnricher): void {
	fences.set(fenceLanguage(language), enricher);
}

export function fenceEnricher(language: string): FenceEnricher | undefined {
	return fences.get(fenceLanguage(language));
}
