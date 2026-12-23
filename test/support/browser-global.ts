export const browserGlobal = {};
(globalThis as { browser?: unknown }).browser = browserGlobal;
