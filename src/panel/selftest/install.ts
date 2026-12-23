import type { EngineRefs } from "../session.ts";
import { testAttachmentComposer } from "./attachments.ts";
import { testFramedPage } from "./framed.ts";
import { testLocalFilePage } from "./local-file.ts";
import { testMarkdown } from "./markdown.ts";
import { testPageTools } from "./page-tools.ts";
import { testPanel } from "./panel.ts";
import { selftest } from "./run.ts";
import { testToolCards } from "./tool-cards.ts";
import { testWorkspace } from "./workspace.ts";

export function installSelftest(engine: EngineRefs) {
	const panelTests = (origin?: string) => testPanel(engine, origin);
	(globalThis as { __oshawottTest?: unknown }).__oshawottTest = {
		toolCards: testToolCards, markdown: testMarkdown, panel: panelTests,
		attachments: testAttachmentComposer, workspace: testWorkspace, pageTools: testPageTools, localFile: testLocalFilePage, framed: testFramedPage,
	};
	const origin = new URLSearchParams(location.search).get("selftest");
	if (origin) void selftest(origin, panelTests);
}
