import { createApp } from "vue";
import { PanelApp } from "./app.tsx";
import { createPanelHost } from "./connection.ts";
import { PanelController } from "./controller.ts";
import { language } from "./i18n/index.ts";
import { applyTheme, savedTheme } from "./theme.ts";
import { toastError } from "./ui.ts";

applyTheme(savedTheme());
document.documentElement.lang = language();
const controller = new PanelController(createPanelHost());
createApp(PanelApp, { controller }).mount(document.body);

void controller.start().then((engine) => {
	// Positive branch: esbuild only drops a dynamically imported chunk from a release build in this form.
	if (__OSHAWOTT_DEV__) void import("./selftest/install.ts").then(({ installSelftest }) => installSelftest(engine));
}).catch(toastError);
