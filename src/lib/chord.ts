export * from "@earendil-works/chord";
export { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";

import type { Schema } from "@earendil-works/chord";
import { oneOf as enumOf } from "@earendil-works/pi-schema";

/** One of `values`, for schemas a model reads: an enum with its type, which every provider honors. */
export const choice = <const V extends readonly string[]>(values: V): Schema<V[number]> => ({ type: "string", ...enumOf(values) });

/** `schema` with a description, for a model to read. */
export const about = <T>(schema: Schema<T>, description: string): Schema<T> => ({ ...schema, description });

export function uncheckedAs<T>(schema: Schema<unknown>): Schema<T> {
	return schema as Schema<T>;
}
