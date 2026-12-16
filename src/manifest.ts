import type { Target } from "./platform/target.ts";

/** Pin the unpacked ID so moving the build directory keeps chats, files and API keys on the same extension origin. */
export const CHROMIUM_KEY =
	"MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoRB95+jYjZFX7/SFXV+nU+mQdRHP/Iam3cOn9RJKJQirf1kYWWeMC7mbMbNXvam5He0sNut4zuBepGO3F2z8Jg3w+KbQ43SrTrnBkoLXG3ABnYVPEQZuznQhFX548buYqL8QIQyBFCnNKBv7Mt098ln9I6XqbVsAAo1Pp0uc3RFPHm0JNidkJP75x/Yadb1O93/SEAVzdK+DB/viBBSlqpVISi8/FftYaH2oi1QjYcA/krL4nMcvQw+acLTrBmlU9KBl4tlxq6DVhzioDQ1GbiI/bDd+2iAtCiNubMF8tXFLxBEu7G9rI+0b3O8iEtvndJ3kjz3jp3v0Og4eP5UDMQIDAQAB";

/**
 * Releases carry the signed xpi and an update manifest naming it. Installed Firefox copies keep checking the update URL
 * they were installed with, so this must not move.
 */
export const RELEASES = "https://github.com/ming-kang/Oshawott/releases";

const ICONS = { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 96: "icons/icon-96.png", 128: "icons/icon-128.png" };

export function manifestFor(target: Target, version: string): Record<string, unknown> {
	const common = {
		manifest_version: 3,
		name: "Oshawott",
		version,
		description: "A durable AI agent for your browser, built on Pi Durable.",
		icons: ICONS,
		action: { default_title: "Oshawott", default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" } },
		// webRequest only observes: the requests an action started, for its receipt.
		permissions: ["tabs", "tabGroups", "scripting", "alarms", "storage", "webRequest"],
		host_permissions: ["<all_urls>"],
		// QuickJS (code mode) is WebAssembly.
		content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
	};

	if (target === "chromium") {
		return {
			...common,
			key: CHROMIUM_KEY,
			minimum_chrome_version: "120",
			// The debugger is native input: trusted pointer and key events, page dialogs and requests, any tab's picture.
			permissions: [...common.permissions, "offscreen", "sidePanel", "debugger"],
			background: { service_worker: "background.js", type: "module" },
			side_panel: { default_path: "panel.html" },
		};
	}
	return {
		...common,
		background: { scripts: ["background.js"], type: "module" },
		sidebar_action: {
			default_panel: "panel.html",
			default_title: "Oshawott",
			default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" },
			open_at_install: false,
		},
		browser_specific_settings: {
			// Keep the add-on identity stable so its local data stays under one extension origin. Page contents, tab
			// URLs and titles go to the model provider the user chose; Firefox 140 is the first to show that at install.
			gecko: {
				id: "oshawott@astralyn",
				strict_min_version: "140.0",
				data_collection_permissions: { required: ["websiteContent", "browsingActivity"] },
				update_url: `${RELEASES}/latest/download/updates.json`,
			},
		},
	};
}
