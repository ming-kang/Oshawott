export * from "@earendil-works/chord";
export { BACKGROUND_CONTEXT, type Context, withAbortSignal, withoutAbortSignal } from "@earendil-works/chord/context";

import type { Schema } from "@earendil-works/chord";
import { oneOf as enumOf } from "@earendil-works/pi-schema";

export const choice = <const V extends readonly string[]>(values: V): Schema<V[number]> => ({ type: "string", ...enumOf(values) });

export const about = <T>(schema: Schema<T>, description: string): Schema<T> => ({ ...schema, description });

export function uncheckedAs<T>(schema: Schema<unknown>): Schema<T> {
	return schema as Schema<T>;
}
