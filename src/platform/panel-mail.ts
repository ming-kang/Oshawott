import { ext } from "./webext.ts";

/** What the background asks a window's panel to do, kept until that panel is open. */
export type PanelMail = { readonly open: number } | { readonly quote: { readonly text: string; readonly url: string } };

const keyOf = (windowId: number) => `oshawott:panel-mail:${windowId}`;

async function read(key: string): Promise<PanelMail[]> {
	return (await ext.storage.session.get(key))[key] as PanelMail[] | undefined ?? [];
}

export async function mailPanel(windowId: number, mail: PanelMail): Promise<void> {
	const key = keyOf(windowId);
	await ext.storage.session.set({ [key]: [...await read(key), mail] });
}

export async function receiveMail(accept: (mail: PanelMail) => void): Promise<void> {
	const { id } = await ext.windows.getCurrent();
	if (id === undefined) return;
	const key = keyOf(id);
	const take = async () => {
		const mail = await read(key);
		if (!mail.length) return;
		await ext.storage.session.remove(key);
		for (const each of mail) accept(each);
	};
	ext.storage.session.onChanged.addListener((changes) => { if (changes[key]?.newValue) void take(); });
	await take();
}
