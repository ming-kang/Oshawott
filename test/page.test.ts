import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSnapshot } from "../src/engine/browser-tools/render.ts";
import { snapshotOf } from "../src/engine/browser-tools/snapshot.ts";
import { clip, cut } from "../src/lib/text.ts";
import { readback } from "../src/page/fields.ts";
import { RefTable } from "../src/page/refs.ts";
import { pageShowing } from "./support/world.ts";

const node = () => ({ isConnected: true });

test("a ref keeps to its element, and never names one of another document", () => {
	const refs = new RefTable<ReturnType<typeof node>>("b");
	const a = node();
	const ref = refs.show(a, 'button "Add"');
	const next = refs.show(node(), 'button "Remove"');
	assert.deepEqual([ref, next, refs.show(a, 'button "Add"')], ["b1", "b2", "b1"]);
	assert.equal(refs.resolve(ref), a);
	assert.throws(() => refs.resolve("ab1"), /another page, or from before/);
	assert.throws(() => refs.resolve("e.1"), /not an element ref/);
	assert.throws(() => refs.resolve("b3"), /no longer on the page/);
	a.isConnected = false;
	assert.throws(() => refs.resolve(ref), /b1 \(button "Add"\) is no longer on the page/);
});

test("an element that became something else is refused once, saying what it is now", () => {
	const refs = new RefTable<{ isConnected: boolean; is: string }>("b");
	const row = { isConnected: true, is: 'link "Message 5"' };
	const ref = refs.show(row, row.is);
	assert.equal(refs.confirm(ref, ({ is }) => is), row);
	row.is = 'link "Message 30"';
	assert.throws(() => refs.confirm(ref, ({ is }) => is), /Nothing was done: b1 was link "Message 5" and is now link "Message 30"/);
	assert.equal(refs.confirm(ref, ({ is }) => is), row, "whoever repeats the call has been told");
});

const elements = [{ ref: "b1", role: "link", name: "Otter plush" }, { ref: "b2", role: "button", name: "Add to cart" }, { ref: "b3", role: "button", name: "Checkout" }];
const shop = {
	...pageShowing('- link "Otter plush" [b1]', "  $12", '  button "Add to cart" [b2]', ...Array.from({ length: 6 }, (_, i) => `Review ${i}`), 'button "Checkout" [b3]'),
	elements,
};

test("find keeps the matching lines with those around them, and only their elements", () => {
	const found = snapshotOf(shop, { find: "ADD to  cart" });
	assert.equal(found.text, '- link "Otter plush" [b1]\n  $12\n  button "Add to cart" [b2]\nReview 0\nReview 1');
	assert.deepEqual(found.elements.map(({ ref }) => ref), ["b1", "b2"]);
	assert.equal(found.matched, 1);
	assert.match(snapshotOf(shop, { find: "review 0" }).text + snapshotOf(shop, { find: "o" }).text, /…/);
	const none = snapshotOf(shop, { find: "otters" });
	assert.deepEqual([none.text, none.matched, none.elements], ["", 0, []]);
});

test("a cut outline ends between lines and continues from where it says", () => {
	const whole = shop.lines.join("\n");
	let read = "";
	for (let textOffset = 0; textOffset < whole.length;) {
		const part = snapshotOf(shop, { textOffset, maxChars: 40 });
		assert.ok(!part.truncated || part.text.endsWith("\n"));
		read += part.text;
		textOffset += part.text.length;
		if (part.truncated) assert.ok(renderSnapshot(part).includes(`textOffset=${textOffset} continues`));
	}
	assert.equal(read, whole);
});

test("a field readback reports a value the page changed", () => {
	assert.deepEqual(readback("a@b.c", "a@b.c"), { value: "a@b.c" });
	const back = readback("A@B.C", "a@b.c");
	assert.equal(back.value, "A@B.C");
	assert.match(back.note ?? "", /reformatted or rejected/);
	assert.equal(readback("  padded  ", "padded").value, "padded");
});

test("cut and clip stay inside the bound and keep surrogate pairs whole", () => {
	assert.deepEqual(cut("short", 10), ["short", false]);
	assert.deepEqual(cut("abcdef", 3), ["abc", true]);
	assert.deepEqual(cut("ab😀", 3), ["ab", true]);
	assert.equal(clip("abcdef", 4), "abc…");
	assert.equal(clip("abcd", 4), "abcd");
});
