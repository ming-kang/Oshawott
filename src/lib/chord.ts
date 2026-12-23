export * from "@earendil-works/chord";
export { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";

import type { Schema } from "@earendil-works/chord";

export function uncheckedAs<T>(schema: Schema<unknown>): Schema<T> {
	return schema as Schema<T>;
}
