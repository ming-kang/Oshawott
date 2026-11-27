import { createApp } from "vue";
import { PanelApp } from "./app.tsx";
import { createPanelHost } from "./connection.ts";
import { PanelController } from "./controller.ts";
import { language } from "./i18n/index.ts";
import { initializeTheme } from "./settings.tsx";
import { toastError } from "./ui.ts";

initializeTheme();
document.documentElement.lang = language();
const controller = new PanelController(createPanelHost());
createApp(PanelApp, { controller }).mount(document.body);

void controller.start().then((held) => {
	// Positive branch: esbuild only drops a dynamically imported chunk from a release build in this form.
	if (__OSHAWOTT_DEV__) void import("./selftest/install.ts").then(({ installSelftest }) => installSelftest(held));
}).catch(toastError);
