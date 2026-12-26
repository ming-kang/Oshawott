import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import type { FauxResponseFactory, OAuthCredential, Provider, ToolResultMessage } from "@earendil-works/pi-ai";
import { readToolDetails, type ToolDetails } from "../contracts/tool-details.ts";

const DEMO_PROVIDER = "demo";

const CJK = /\p{Script=Han}/u;

const OUTLINE_ELEMENT = /(\S+)(?: "((?:[^"\\]|\\.)*)")? \[([a-z]+\d+)\]/g;

const textOf = (result: ToolResultMessage) => result.content.map((block) => (block.type === "text" ? block.text : "")).join("");

function answer(snapshot: Extract<ToolDetails, { kind: "page_snapshot" }> | undefined, error: string | undefined, zh: boolean) {
	if (!snapshot) return zh ? `没能读取页面：${error ?? "没有结果"}。` : `I could not read the page: ${error ?? "no result"}.`;
	const { text } = snapshot;
	const elements = [...text.matchAll(OUTLINE_ELEMENT)].slice(0, 5);
	const rows = elements.map(([, role, name = "", ref]) => `| \`${ref}\` | ${role} | ${name.replace(/\|/g, "\\|") || "—"} |`).join("\n");
	const size = zh ? `${[...text.replace(/\s+/g, "")].length} 个字符` : `${text.split(/\s+/).filter(Boolean).length} words`;
	const host = new URL(snapshot.url).host || (zh ? "这个页面" : "this page");
	const click = JSON.stringify({ tool: "page_click", args: { at: elements[0]?.[3] ?? "b1" } }, null, 2);
	return (
		zh
			? [
					`## ${snapshot.title || "无标题页面"}`,
					"",
					`我用 \`page_snapshot\` 读取了 **${host}**：`,
					"",
					`- 可见文字约 ${size}`,
					`- ${snapshot.elementCount} 个可交互元素，前几个如下`,
					"",
					"| ref | 类型 | 名称 |",
					"|---|---|---|",
					rows || "| — | — | — |",
					"",
					"要操作其中一个，我会把它的 ref 交给工具：",
					"",
					"```json",
					click,
					"```",
					"",
					"> 这是开发版的演示模型。在设置里填入 API key 即可换成真实模型。",
				]
			: [
					`## ${snapshot.title || "Untitled page"}`,
					"",
					`I read **${host}** with \`page_snapshot\`:`,
					"",
					`- about ${size} of visible text`,
					`- ${snapshot.elementCount} interactive elements, the first ones below`,
					"",
					"| ref | role | name |",
					"|---|---|---|",
					rows || "| — | — | — |",
					"",
					"To act on one, I pass its ref to a tool:",
					"",
					"```json",
					click,
					"```",
					"",
					"> This is the dev build's demo model. Add an API key in Settings for a real one.",
				]
	).join("\n");
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'）)\]]+/i;

function fileFor(url: string): string {
	const name = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
	return /^[\w.-]{1,64}$/.test(name) && name.includes(".") ? name : "page.html";
}

function measureScript(path: string): string {
	const summary = `${path}.stats.json`;
	return [
		`const chunks = [];`,
		`for (let offset = 0; ; ) {`,
		`  const part = await tools.read_text({ path: ${JSON.stringify(path)}, offset });`,
		`  chunks.push(part.text);`,
		`  if (part.eof) break;`,
		`  offset = part.nextOffset;`,
		`}`,
		`const text = chunks.join("");`,
		String.raw`const lines = text.split("\n");`,
		`const measured = {`,
		`  path: ${JSON.stringify(path)},`,
		`  characters: text.length,`,
		`  lines: lines.length,`,
		String.raw`  words: text.split(/\s+/).filter(Boolean).length,`,
		`  firstLine: (lines.find((line) => line.trim()) ?? "").slice(0, 160),`,
		`};`,
		`await tools.write({ path: ${JSON.stringify(summary)}, content: JSON.stringify(measured, null, 2) });`,
		`return { ...measured, summary: ${JSON.stringify(summary)} };`,
	].join("\n");
}

function fetchFailed(error: string, zh: boolean) {
	return zh ? `下载失败：${error}` : `The download failed: ${error}`;
}

function measured(text: string, zh: boolean) {
	const block = ["```", text.trim(), "```"];
	const path = /"path":\s*"([^"]+)"/.exec(text)?.[1] ?? "";
	const link = `[${path.split("/").at(-1)}](sandbox:${path})`;
	return (
		zh
			? ["## 已下载", "", `文件：${link}，代码模式量出来的结果：`, "", ...block, "", "> 这是开发版的演示模型。"]
			: ["## Downloaded", "", `The file: ${link}. What the code mode script measured:`, "", ...block, "", "> This is the dev build's demo model."]
	).join("\n");
}

export function demoProvider() {
	const handle = fauxProvider({
		provider: DEMO_PROVIDER,
		models: [{ id: "demo-reader", name: "Demo (scripted)", reasoning: true }],
		tokensPerSecond: 60,
	});
	const respond: FauxResponseFactory = (context) => {
		handle.appendResponses([respond]);
		const last = context.messages.findLast((message) => message.role !== "system");
		const asked = [...context.messages].reverse().find((message) => message.role === "user");
		const requested = asked ? typeof asked.content === "string" ? asked.content : asked.content.map((block) => block.type === "text" ? block.text : "").join(" ") : "";
		const zh = CJK.test(requested);
		const url = URL_IN_TEXT.exec(requested)?.[0]?.replace(/[.,，。;；!?！？]+$/, "");
		const method = /^\s*POST\s+https?:\/\//i.test(requested) ? "POST" : "GET";
		if (/\bfail\b|失败/.test(requested)) {
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: `500: {"message":"The server had an error while processing your request","type":"server_error"}` });
		}
		if (/\bsign in\b|登录/.test(requested) && last?.role === "user") {
			return fauxAssistantMessage(fauxToolCall("ask_user", { request: zh ? "请在这个页面登录，完成后告诉我。" : "Please sign in on this page, then come back." }), { stopReason: "toolUse" });
		}
		if (/^\s*(?:open\s|打开)/i.test(requested) && url && last?.role === "user") return fauxAssistantMessage(fauxToolCall("tab_open", { url }), { stopReason: "toolUse" });
		const steps = /\bsteps?\b|步骤/.test(requested);
		if (steps && last?.role === "toolResult") {
			return fauxAssistantMessage(zh ? "四步都跑完了。" : "All four steps finished.");
		}
		if (steps && last?.role === "user") {
			return fauxAssistantMessage(
				[
					fauxThinking(zh ? "按顺序跑几个工具，看面板怎么折叠一长串调用。" : "Run several tools in sequence to exercise the folded group."),
					fauxToolCall("page_snapshot", { maxChars: 2000 }),
					fauxToolCall("ls", { path: "." }),
					fauxToolCall("read", { path: "missing.txt" }),
					fauxToolCall("codemode", { code: `return { steps: 4, done: true };` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		if (last?.role === "toolResult" && last.toolName === "fetch") {
			const text = textOf(last);
			if (last.isError) return fauxAssistantMessage(fetchFailed(text, zh));
			const saved = /Saved the body to (\S+)\.$/m.exec(text)?.[1] ?? "page.html";
			return fauxAssistantMessage(
				[
					fauxText(zh ? "下载好了，我用代码模式读一下这个文件。" : "Downloaded. Let me measure the file in code mode."),
					fauxToolCall("codemode", { code: measureScript(saved) }),
				],
				{ stopReason: "toolUse" },
			);
		}
		if (last?.role === "toolResult" && last.toolName === "codemode") {
			const text = textOf(last);
			return fauxAssistantMessage(last.isError ? fetchFailed(text, zh) : measured(text, zh));
		}
		const command = /^\s*\$\s+(.+)/s.exec(requested)?.[1];
		if (last?.role === "user" && command) return fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" });
		if (last?.role === "toolResult" && last.toolName === "bash") {
			return fauxAssistantMessage(`${zh ? "命令的输出" : "The command's output"}:\n\n\`\`\`\n${textOf(last).trim()}\n\`\`\``);
		}
		if (last?.role === "user" && url) {
			return fauxAssistantMessage(
				[
					fauxThinking(zh ? "用户给了一个网址。先下载到工作区，再用代码模式处理。" : "The user gave an address. I download it into the workspace, then process it in code mode."),
					fauxText(zh ? "我先把它下载下来。" : "Let me download it first."),
					fauxToolCall("fetch", { url, method, saveTo: fileFor(url) }),
				],
				{ stopReason: "toolUse" },
			);
		}
		const clicking = /\bclick\b|点击/i.test(requested);
		if (last?.role === "toolResult" && last.toolName === "page_click") {
			const text = textOf(last);
			return fauxAssistantMessage(last.isError ? (zh ? `没有点击：${text}` : `I did not click: ${text}`) : (zh ? "点好了。" : "Clicked."));
		}
		if (last?.role === "toolResult" && last.toolName === "page_snapshot" && clicking && !last.isError) {
			const ref = readToolDetails(last.details, "page_snapshot")?.firstButtonRef;
			if (ref) return fauxAssistantMessage([fauxToolCall("page_click", { at: ref })], { stopReason: "toolUse" });
		}
		if (last?.role === "toolResult") {
			const text = textOf(last);
			const snapshot = last.isError ? undefined : readToolDetails(last.details, "page_snapshot");
			return fauxAssistantMessage(answer(snapshot, last.isError ? text : undefined, zh));
		}
		return fauxAssistantMessage(
			[
				fauxThinking(
					zh
						? "用户在问当前标签页。先用 page_snapshot 读取页面，再根据快照回答。"
						: "The user asks about their tab. I read it first, then answer from the snapshot.",
				),
				fauxText(zh ? "我先读一下这个页面。" : "Let me read the page first."),
				fauxToolCall("page_snapshot", { maxChars: 4000 }),
			],
			{ stopReason: "toolUse" },
		);
	};
	handle.setResponses([respond]);
	return { ...handle.provider, name: "Demo" };
}

export function demoAccountProvider(): Provider {
	const handle = fauxProvider({ provider: "demo-account", models: [{ id: "demo-account", name: "Demo account" }] });
	handle.setResponses([() => fauxAssistantMessage("Signed in to the demo account.")]);
	const credential = (): OAuthCredential => ({ type: "oauth", access: "demo-access", refresh: "demo-refresh", expires: Date.now() + 3_600_000 });
	return {
		...handle.provider,
		name: "Demo account",
		auth: {
			oauth: {
				name: "Demo account",
				loginLabel: "Sign in with the demo account",
				login: async (interaction) => {
					interaction.notify({ type: "device_code", userCode: "DEMO-1234", verificationUri: "https://example.com/device", expiresInSeconds: 600 });
					const code = await interaction.prompt({ type: "manual_code", message: "Enter demo", placeholder: "demo", signal: interaction.signal });
					if (code.trim() !== "demo") throw new Error("Missing authorization code");
					return credential();
				},
				refresh: async () => credential(),
				toAuth: async ({ access }) => ({ apiKey: access }),
			},
		},
	};
}
