type Args = Readonly<Record<string, unknown>>;

const placeOf = (ref: unknown, x: unknown, y: unknown) => ref ?? (x === undefined || y === undefined ? undefined : [x, y]);
const given = (args: Args): Args => Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));

/** Arguments with their place in `at`, also those of chats from when `ref`, or `x` and `y`, gave it. */
export const atArgs = ({ ref, x, y, at = placeOf(ref, x, y), ...args }: Args): Args => given({ ...args, at });

/** Arguments of a drag with its ends in `from` and `to`, also those of chats from before them. */
export const dragArgs = ({ ref, x, y, toRef, toX, toY, from = placeOf(ref, x, y), to = placeOf(toRef, toX, toY), ...args }: Args): Args =>
	given({ ...args, from, to });
