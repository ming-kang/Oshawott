import { readFile } from "node:fs/promises";
import { dirname } from "node:path";

export const BROWSER_FLOWS = {
	anthropic: ["loadAnthropicOAuth", "./anthropic.js", "anthropicOAuth"],
	"openai-codex": ["loadOpenAICodexOAuth", "./openai-codex.js", "openaiCodexOAuth"],
	"github-copilot": ["loadGitHubCopilotOAuth", "./github-copilot.js", "githubCopilotOAuth"],
	"kimi-coding": ["loadKimiCodingOAuth", "./kimi-coding.js", "kimiCodingOAuth"],
	meta: ["loadMetaOAuth", "./meta.js", "metaOAuth"],
	xai: ["loadXaiOAuth", "./xai.js", "xaiOAuth"],
};
const NODE_FLOWS = ["loadOpenAIChatGPTOAuth", "loadGoogleAiUltraOAuth", "loadOpenRouterOAuth", "loadRadiusOAuth"];

const OAUTH_DIR = /[\\/]pi-ai[\\/]dist[\\/]auth[\\/]oauth[\\/]/;

export function loaderSource() {
	return [
		...Object.values(BROWSER_FLOWS).map(([loader, module, name]) =>
			`export const ${loader} = async () => (await import(${JSON.stringify(module)})).${name};`),
		...NODE_FLOWS.map((loader) =>
			`export const ${loader} = async () => { throw new Error("This sign-in needs a loopback callback and is not available in a browser."); };`),
		"export function registerBundledOAuthFlowLoaders() {}",
	].join("\n");
}

/** Pi-AI loads its sign-in flows through a variable `import()` no bundler can follow, because some of them need Node. */
export function piOAuth() {
	return {
		name: "pi-oauth",
		setup(build) {
			build.onLoad({ filter: /[\\/]pi-ai[\\/]dist[\\/]auth[\\/]oauth[\\/]load\.js$/ }, (args) => ({
				contents: loaderSource(), resolveDir: dirname(args.path), loader: "js",
			}));
			// The copy-code and device-code methods never start the callback server those modules also import.
			build.onResolve({ filter: /^node:http$/ }, (args) =>
				OAUTH_DIR.test(args.importer) ? { path: "node:http", namespace: "pi-oauth" } : undefined);
			build.onLoad({ filter: /.*/, namespace: "pi-oauth" }, () => ({
				contents: `export function createServer() { throw new Error("A loopback callback server is not available in a browser."); }`,
				loader: "js",
			}));
		},
	};
}

const NODE_ONLY = /[\\/]pi-ai[\\/]dist[\\/](?:auth[\\/]context|env-api-keys|api[\\/]bedrock-converse-stream\.lazy)\.js$/;
const VARIABLE_IMPORT = /\bimport\(__rewriteRelativeImportExtension\((?:new URL\((\w+), import\.meta\.url\)\.href|(\w+))\)\)/g;

/** AMO's validator flags an `import()` of a value it cannot check. */
export function piNodeOnly() {
	return {
		name: "pi-node-only",
		setup(build) {
			build.onLoad({ filter: NODE_ONLY }, async (args) => {
				const source = await readFile(args.path, "utf8");
				const contents = source.replace(VARIABLE_IMPORT, (_, resolved, bare) =>
					`Promise.reject(new Error(\`\${${resolved ?? bare}} is not available in a browser.\`))`);
				if (contents === source) throw new Error(`${args.path} no longer has the import() this build replaces`);
				return { contents, resolveDir: dirname(args.path), loader: "js" };
			});
		},
	};
}

const PDFJS = /[\\/]pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf(?:\.worker)?\.mjs$/;
const PDFJS_VARIABLE_IMPORT = /\bimport\(\s*\/\*webpackIgnore: true\*\/[^)]*\)/g;

/** The same for pdf.js: its worker is bundled, and reading text decodes no images. */
export function pdfjsBundled() {
	return {
		name: "pdfjs-bundled",
		setup(build) {
			build.onLoad({ filter: PDFJS }, async (args) => {
				const source = await readFile(args.path, "utf8");
				const contents = source.replace(PDFJS_VARIABLE_IMPORT, 'Promise.reject(new Error("Not part of this build."))');
				if (contents === source) throw new Error(`${args.path} no longer has the import() this build replaces`);
				return { contents, resolveDir: dirname(args.path), loader: "js" };
			});
		},
	};
}

export function staticNodeImports(source) {
	return [...source.matchAll(/(?:^|[;\n}])\s*(?:import|export)\b[^;"'()]*?["'](node:[\w/]+)["']/g)].map((match) => match[1]);
}
