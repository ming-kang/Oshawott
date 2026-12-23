import type { Principal } from "../contracts/hosts.ts";
import { defineFacet } from "../lib/chord.ts";
import { serveChat } from "./chat-facet.ts";
import { serveChats } from "./chats-facet.ts";
import type { EngineServices } from "./facet-services.ts";
import { serveProviders } from "./providers-facet.ts";
import { serveSettings } from "./settings-facet.ts";
import { serveWorkspace } from "./workspace-facet.ts";

export const panelFacet = (services: EngineServices) => defineFacet<Principal>((host) => {
	serveChats(host, services);
	serveChat(host, services);
	serveWorkspace(host, services);
	serveSettings(host, services);
	serveProviders(host, services);
});
