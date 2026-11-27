import { testAttachmentComposer } from "./attachments.ts";
import { testLocalFilePage } from "./local-file.ts";
import { testMarkdown } from "./markdown.ts";
import { testPageTools } from "./page-tools.ts";
import { testPanel } from "./panel.ts";
import { selftest } from "./run.ts";
import { testToolCards } from "./tool-cards.ts";

type Held = Parameters<typeof testPanel>[0];

/** Dev-only entry, dynamically imported so production builds drop every selftest module. */
export function installSelftest(held: Held) {
	const panelTests = (origin?: string) => testPanel(held, origin);
	(globalThis as { __oshawottTest?: unknown }).__oshawottTest = {
		toolCards: testToolCards, markdown: testMarkdown, panel: panelTests,
		attachments: testAttachmentComposer, pageTools: testPageTools, localFile: testLocalFilePage,
	};
	const origin = new URLSearchParams(location.search).get("selftest");
	if (origin) void selftest(origin, panelTests);
}
