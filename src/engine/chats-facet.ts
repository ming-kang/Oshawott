import { configure } from "@earendil-works/pi-durable";
import { Chats, type ChatStatus, type ChatSummary } from "../contracts/chat.ts";
import type { Principal } from "../contracts/hosts.ts";
import type { FacetHost } from "../lib/chord.ts";
import type { ActivitySnapshot } from "./activity.ts";
import { chatTitle, findVersion } from "./chats.ts";
import { configureDefault } from "./configuration.ts";
import { ChatsDoc, type ChatsState, SettingsDoc } from "./docs.ts";
import { gone } from "./errors.ts";
import { type EngineServices, requirePanel } from "./facet-services.ts";
import { forkChat } from "./forks.ts";
import { syncInstructions } from "./instructions.ts";

function summaries({ chats }: Readonly<ChatsState>, activity: ActivitySnapshot): ChatSummary[] {
	const statuses = new Map<number, ChatStatus>(activity.items.map((item) => [item.id, item.status]));
	return chats.map((chat) => ({
		id: chat.id, title: chatTitle(chat), current: chat.current,
		versions: chat.versions.map(({ id, createdAt, updatedAt, fork, news }) => ({
			id, createdAt, updatedAt, status: statuses.get(id) ?? "idle",
			fork: fork && { parent: fork.parent, at: fork.at, slot: fork.slot },
			...(news ? { news } : {}),
		})),
	}));
}

export function serveChats(host: FacetHost<Principal>, services: EngineServices) {
	const { harness, chats, models, fileDeletes } = services;
	host.serve(Chats, (_params, principal, self) => {
		requirePanel(principal);
		const list = self.follow((observer, ctx) => harness.observeDoc(ChatsDoc, observer, ctx));
		const activity = self.follow((observer) => services.activity.observe(observer));
		return {
			chats: self.derive([list, activity], ([list, activity]) => summaries(list, activity)),
			createChat: async ({ configuration }, ctx) => {
				const createdAt = services.now();
				const conversation = await harness.createConversation({
					ownership: { kind: "ownerless" },
					init: async (tx, id) => {
						const settings = await tx.doc(SettingsDoc);
						if (configuration) configureDefault(settings, models, configuration);
						await configure(tx, id, { model: settings.defaultModel, thinkingLevel: settings.defaultThinkingLevel });
						(await tx.doc(ChatsDoc)).chats.push({
							id, firstInput: null, name: null, current: id, versions: [{ id, createdAt, updatedAt: createdAt, fork: null }],
						});
						await syncInstructions(tx, [{ id }]);
					},
				}, ctx);
				return conversation.id;
			},
			deleteChat: ({ id }, ctx) => chats.exclusive(id, ctx, async ({ chat }) => {
				await fileDeletes.deleteConversations(chat.versions.map((version) => version.id), (state) => {
					state.chats = state.chats.filter((item) => item.id !== chat.id);
				}, ctx);
				return null;
			}),
			renameChat: async ({ id, title }, ctx) => {
				await harness.commit(async (tx) => {
					const chat = (await tx.doc(ChatsDoc)).chats.find((item) => item.id === id);
					if (!chat) throw gone(id);
					chat.name = { by: "user", text: title.trim() };
				}, ctx);
				return null;
			},
			forkChat: (request, ctx) => forkChat(services, request, ctx),
			showVersion: async ({ version }, ctx) => {
				await harness.commit(async (tx) => {
					const found = findVersion(await tx.doc(ChatsDoc), version);
					if (!found) throw gone(version);
					found.chat.current = version;
				}, ctx);
				return null;
			},
			seen: async ({ version }, ctx) => {
				await harness.commit(async (tx) => {
					for (const each of findVersion(await tx.doc(ChatsDoc), version)?.chat.versions ?? []) delete each.news;
				}, ctx);
				return null;
			},
		};
	});
}
