export const BROWSER_FLOWS: Record<string, [loader: string, module: string, name: string]>;
export function loaderSource(): string;
export function staticNodeImports(source: string): string[];
