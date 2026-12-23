import { AgentDoc, defineTool } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { arr, int, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { ToolDetails } from "../../contracts/tool-details.ts";
import { toBase64 } from "../../lib/base64.ts";
import { chatFiles } from "../workspace/chat-files.ts";
import { BrowserCall, type BrowserToolsOptions, reply, requirePage } from "./call.ts";
import { tabId } from "./params.ts";

const SHOWN_LONG_SIDE = 1280;
const SHOWN_MAX_ZOOM = 4;
const SHOWN_JPEG_QUALITY = 0.85;
const SAVED_JPEG_QUALITY = 0.92;

type Region = readonly [x0: number, y0: number, x1: number, y1: number];

function regionOf(given: readonly number[] | undefined): Region | undefined {
	if (given === undefined) return undefined;
	const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = given;
	if (!(x1 > x0 && y1 > y0)) throw new Error(`Not a region: [${given.join(", ")}]. Pass [x0, y0, x1, y1] in viewport CSS pixels.`);
	return [x0, y0, x1, y1];
}

function cropOf(region: Region | undefined, dpr: number, { width, height }: ImageBitmap) {
	if (!region) return { x: 0, y: 0, width, height };
	const within = (value: number, max: number) => Math.max(0, Math.min(max, value * dpr));
	const [x, y, right, bottom] = [within(region[0], width), within(region[1], height), within(region[2], width), within(region[3], height)];
	if (right - x < 1 || bottom - y < 1) throw new Error(`The region [${region.join(", ")}] is outside the captured viewport.`);
	return { x, y, width: right - x, height: bottom - y };
}

async function draw(dataUrl: string, region: Region | undefined, dpr: number, { type, quality, scaled }: { type: string; quality: number; scaled: boolean }) {
	const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
	try {
		const crop = cropOf(region, dpr > 0 ? dpr : 1, bitmap);
		const zoom = scaled ? Math.min(SHOWN_MAX_ZOOM, SHOWN_LONG_SIDE / Math.max(crop.width, crop.height)) : 1;
		const canvas = new OffscreenCanvas(Math.max(1, Math.round(crop.width * zoom)), Math.max(1, Math.round(crop.height * zoom)));
		const drawing = canvas.getContext("2d");
		if (!drawing) throw new Error("This browser cannot draw screenshots.");
		drawing.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
		const blob = await canvas.convertToBlob({ type, quality });
		return { bytes: new Uint8Array(await blob.arrayBuffer()), size: { width: canvas.width, height: canvas.height } };
	} finally {
		bitmap.close();
	}
}

const detailsOf = (screenshot: { width: number; height: number }, savedTo?: string): ToolDetails =>
	({ kind: "page_screenshot", screenshot, ...(savedTo === undefined ? {} : { savedTo }) });

export const screenshotTool = (options: BrowserToolsOptions) => defineTool({
	name: "page_screenshot",
	description:
		"Picture the tab's visible viewport. A tab in the background may have no picture to give: tab_activate it first.",
	parameters: obj({
		region: opt(arr(num(), { minItems: 4, maxItems: 4, description: "Only this part, enlarged: [x0, y0, x1, y1] in viewport CSS pixels." })),
		saveTo: opt(str({
			description: "Instead of showing the picture, save it at full resolution to this file of the chat, a PNG if so named, else " +
				"a JPEG. That needs no model that sees images; a codemode script shows it with `image(await tools.read({ path }))`.",
		})),
		tabId,
	}),
	structuredOutputSchema: obj({ caption: str(), width: int(), height: int(), savedTo: opt(str()) }),
	replay: "safe",
	execute: async ({ region: given, saveTo, tabId: named }, api, context) => {
		const call = new BrowserCall(options, api, context);
		const { tab, note } = await call.locate(named);
		requirePage(tab, "page_screenshot");
		const { tabId } = tab;
		if (saveTo === undefined) {
			const ref = (await api.snapshot(AgentDoc, api.conversationId, context))?.model;
			const model = ref ? options.models.getModel(ref.provider, ref.modelId) : undefined;
			if (!model?.input.includes("image")) throw new Error("The current model cannot see images: pass saveTo to keep the screenshot as a file instead.");
		}
		const region = regionOf(given);
		const view = await call.read({ tabId, frameId: 0 }, (page, context) => page.viewport(context));
		const { dataUrl } = await call.browser((browser) => browser.capture({ tabId, native: options.nativeInput() }, context));
		const caption = region ? `Zoom of [${region.join(",")}]` : `Screenshot of the viewport (${view.width}×${view.height} CSS px)`;
		if (saveTo === undefined) {
			const type = "image/jpeg";
			const { bytes, size } = await draw(dataUrl, region, view.dpr, { type, quality: SHOWN_JPEG_QUALITY, scaled: true });
			return {
				output: [...reply(note, caption), { type: "image" as const, data: toBase64(bytes), mimeType: type }],
				structuredOutput: { caption, ...size },
				details: detailsOf(size),
			};
		}
		const type = /\.png$/i.test(saveTo) ? "image/png" : "image/jpeg";
		const { bytes, size } = await draw(dataUrl, region, view.dpr, { type, quality: SAVED_JPEG_QUALITY, scaled: false });
		const env = chatFiles(api);
		const savedTo = getOrThrow(await env.absolutePath(saveTo, context));
		getOrThrow(await env.writeFile(savedTo, bytes, context));
		return {
			output: reply(note, `${caption}, saved to ${savedTo} (${size.width}×${size.height} px).`),
			structuredOutput: { caption, ...size, savedTo },
			details: detailsOf(size, savedTo),
		};
	},
});
