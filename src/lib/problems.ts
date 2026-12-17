import { ChordError } from "./chord.ts";

/** Keep an English diagnostic for non-panel callers; only the code and arguments drive translation. */
export const problems = {
	"problem.invalidImage": "{0}: the image is not a valid PNG, JPEG, WebP or GIF.",
	"problem.declaredType": "{0}: declared type {1} does not match {2}.",
	"problem.extension": "{0}: its extension does not match {1}.",
	"problem.incomplete": "{0}: the {1} file is truncated or incomplete.",
	"problem.imageSize": "{0}: images are limited to 3.375 MiB each so their inline form stays below 4.5 MiB.",
	"problem.dimensions": "{0}: its image dimensions cannot be read.",
	"problem.pixels": "{0}: images are limited to {1}×{1} pixels.",
	"problem.mime": "{0}: unsupported MIME type {1}.",
	"problem.fileType": "{0}: unsupported file type. Choose UTF-8 text, code, JSON, CSV, Markdown or a supported image.",
	"problem.textSize": "{0}: text attachments are limited to 5 MiB each.",
	"problem.encoding": "{0}: text attachments must be valid UTF-8.",
	"problem.count": "A message can have at most {0} attachments.",
	"problem.messageSize": "Attachments in one message are limited to 24 MiB in total.",
	"problem.quota": "This chat's 100 MiB file quota is exhausted. Delete files or start a new chat.",
	"problem.queueAttachment": "Attachment {0} does not belong to this queued message.",
	"problem.queueImage": "The image content for {0} is unavailable.",
	"problem.empty": "The message cannot be empty.",
	"problem.needVision": "This message contains an image. Choose a vision-capable model first.",
	"problem.visionUnavailable": "The selected model {0} is unavailable. Choose a vision-capable model before sending.",
	"problem.queuedVision": "A queued message contains an image. {0} cannot process images. Choose a vision-capable model or remove the image.",
	"problem.vision": "{0} cannot process images. Choose a vision-capable model before sending.",
	"problem.key": "The API key cannot be empty.",
	"problem.model": "The selected model {0} is unavailable. Choose another model.",
	"problem.thinking": "{0} does not support the {1} thinking level.",
	"problem.provider": "Unknown provider {0}.",
	"problem.providerId": "Provider ID {0} is already in use.",
	"problem.customProvider": "Unknown custom provider {0}.",
	"problem.otherProvider": "Choose a model from another provider.",
	"problem.replacement": "The replacement model is unavailable.",
	"problem.protocol": "The provider URL must use HTTP or HTTPS.",
	"problem.credentials": "The provider URL cannot contain credentials.",
	"problem.query": "The provider URL cannot contain a query or fragment.",
	"problem.emptyProvider": "The provider ID cannot be empty.",
	"problem.emptyName": "The provider name cannot be empty.",
	"problem.emptyModel": "A model ID cannot be empty.",
	"problem.duplicate": "Model IDs must be unique within a provider.",
	"problem.context": "Invalid context window for {0}.",
	"problem.output": "Invalid output limit for {0}.",
	"problem.discoverySize": "The response is larger than {0} MiB.",
	"problem.network": "Model discovery could not reach the provider. Check the URL and extension permission.",
	"problem.list": "The provider returned an invalid model list.",
	"problem.http": "Model discovery failed with HTTP {0}.",
};

export function problem(code: keyof typeof problems, ...args: (string | number)[]) {
	const message = problems[code].replace(/\{(\d)\}/g, (_, index) => String(args[Number(index)]));
	return new ChordError({ code: "invalid", reason: "args", message, details: { problem: code, args } });
}
