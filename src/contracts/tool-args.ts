type Args = Readonly<Record<string, unknown>>;

const legacyPlace = (ref: unknown, x: unknown, y: unknown) => ref ?? (x === undefined || y === undefined ? undefined : [x, y]);
const given = (args: Args): Args => Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));

export const atArgs = ({ ref, x, y, at = legacyPlace(ref, x, y), ...args }: Args): Args => given({ ...args, at });

export const dragArgs = ({ ref, x, y, toRef, toX, toY, from = legacyPlace(ref, x, y), to = legacyPlace(toRef, toX, toY), ...args }: Args): Args =>
	given({ ...args, from, to });
