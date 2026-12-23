export type PageCall = (tabId: number, method: string, args: object) => Promise<any>;

export function pageActions(call: (method: string, args: object) => Promise<any>) {
	const act = async (method: string, args: object) => (await call(method, { native: false, receiptId: crypto.randomUUID(), ...args })).done;
	const clickAt = (at: object, more: object = {}) => act("click", { at, button: "left", count: 1, modifiers: [], ...more });
	return {
		clickAt,
		click: (ref: string, more?: object) => clickAt({ ref }, more),
		type: (ref: string, text: string, submit = false) => act("type", { ref, text, submit }),
		press: (ref: string, key: string, modifiers: string[] = []) => act("press", { ref, key, modifiers }),
		hover: (ref: string, more: object = {}) => act("hover", { at: { ref }, ...more }),
		scroll: (args: { at?: object; pixels?: number }) => act("scroll", args),
		select: (ref: string, option: string) => call("select", { ref, option, receiptId: crypto.randomUUID() }),
		upload: (ref: string, files: object[]) => call("upload", { ref, files, receiptId: crypto.randomUUID() }),
		wait: (expected: object, timeoutMs = 5_000) => call("wait", { expected, gone: false, timeoutMs }),
	};
}
