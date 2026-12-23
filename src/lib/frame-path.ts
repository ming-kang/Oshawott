/**
 * A frame's place in its tab: its index among its parent's frames, after its parent's own place; "" is the page itself.
 * It stands on its own: the Broker injects it as it is.
 */
export function framePath(win: Window = window): string {
	const path: number[] = [];
	for (let at = win; at !== at.parent; at = at.parent) {
		let index = 0;
		while (index < at.parent.length && at.parent[index] !== at) index++;
		path.unshift(index);
	}
	return path.join(".");
}
