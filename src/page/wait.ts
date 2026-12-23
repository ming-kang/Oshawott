import type { Expected } from "../contracts/page.ts";
import { sleep } from "../lib/time.ts";
import { matching, textOf, visible } from "./tree.ts";

const STEP_MS = 100;

export async function wait({ expected, gone, timeoutMs }: { expected: Expected; gone: boolean; timeoutMs: number }): Promise<{ ok: boolean; detail: string }> {
	const present = () => "selector" in expected ? matching(expected.selector).some(visible)
		: textOf(document.body ?? document.documentElement).includes(expected.text);
	const what = "selector" in expected ? expected.selector : `"${expected.text}"`;
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (present() !== gone) return { ok: true, detail: `${what} ${gone ? "is gone" : "is there"}.` };
		if (Date.now() >= deadline) return { ok: false, detail: `${what} ${gone ? "was still there" : "did not appear"} after ${timeoutMs} ms.` };
		await sleep(STEP_MS);
	}
}
