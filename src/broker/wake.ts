import { ext } from "../platform/webext.ts";

export const WAKE_ALARM = "oshawott:wake";
/** Chromium's minimum alarm delay is 30 s. */
const HEARTBEAT_MS = 60_000;

export async function armWake({ active, at }: { active: boolean; at?: number | undefined }) {
	const heartbeat = active ? Date.now() + HEARTBEAT_MS : undefined;
	const when = heartbeat === undefined ? at : at === undefined ? heartbeat : Math.min(heartbeat, at);
	if (when === undefined) await ext.alarms.clear(WAKE_ALARM);
	else await ext.alarms.create(WAKE_ALARM, { when });
}
