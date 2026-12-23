export function isHttpUrl(url: unknown): boolean {
	try {
		const { protocol } = new URL(String(url ?? ""));
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

export function isFileUrl(url: unknown): boolean {
	try {
		return new URL(String(url ?? "")).protocol === "file:";
	} catch {
		return false;
	}
}

export function hostOf(url: unknown): string {
	const raw = String(url ?? "");
	return URL.canParse(raw) ? new URL(raw).host : raw;
}

export function withoutHash(url: string): string {
	const hash = url.indexOf("#");
	return hash < 0 ? url : url.slice(0, hash);
}

export const httpOrigin = (url: string): string | undefined => isHttpUrl(url) ? new URL(url).origin : undefined;
