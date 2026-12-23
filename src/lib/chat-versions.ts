interface ForkedVersion {
	readonly id: number;
	readonly fork: { readonly parent: number; readonly at: number | null } | null;
}

export function entryOrigin<T extends ForkedVersion>(versions: readonly T[], from: T, entry: number): T {
	let version = from;
	while (version.fork && version.fork.at !== null && entry <= version.fork.at) {
		const { parent } = version.fork;
		const next = versions.find((item) => item.id === parent);
		if (!next) break;
		version = next;
	}
	return version;
}
