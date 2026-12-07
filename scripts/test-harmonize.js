// Harmonize Text Sizes's fitting and its choice of sizes (web/harmonize.js), on bubbles and texts made
// of plain numbers: no browser, no page.
//
//   node scripts/test-harmonize.js

const assert = require("assert");
const path = require("path");
const Core = require(path.resolve(__dirname, "..", "web", "harmonize.js"));

const results = [];
const test = (name, run) => {
  try {
    run();
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL ${name}\n     ${String(error.message).split("\n")[0]}`);
  }
};

// An oval bubble, as the page gives it: the filled spans of each of its rows
const oval = (cx, cy, rx, ry) => {
  const top = Math.floor(cy - ry);
  const height = Math.ceil(2 * ry);
  const runs = [];
  for (let iy = 0; iy < height; iy++) {
    const dy = (top + iy + 0.5 - cy) / ry;
    const half = dy * dy < 1 ? rx * Math.sqrt(1 - dy * dy) : 0;
    runs.push(half > 0.5 ? [Math.round(cx - half), Math.round(cx + half)] : []);
  }
  return { left: Math.floor(cx - rx), top, width: Math.ceil(2 * rx), height, runs };
};
// A text of words `letters` wide each, measured at `size`: letters 0.6 of the size wide, a
// space 0.3, lines 1.2 apart
const textOf = (letters, size) => ({
  words: letters.map((count, i) => ({ w: count * 0.6 * size, gap: i < letters.length - 1 ? 0.3 * size : 0, hy: false })),
  hyphen: 0.35 * size,
  lead: 1.2 * size,
  asc: 0.75 * size,
  desc: 0.05 * size,
});
const SENTENCE = [2, 5, 3, 4, 6, 2, 5, 4];
// An item for sizesFor: a sentence in an oval, at a size
const itemOf = (id, size, rx, ry, more) => {
  const bubble = oval(500, 500, rx, ry);
  const room = Core.roomAt(bubble, 500, 500);
  const text = textOf((more && more.letters) || SENTENCE, size);
  const kept = new Map();
  const fit = (at) => {
    if (!kept.has(at)) kept.set(at, Core.bestAt(text, room, at / size).clear / at);
    return kept.get(at);
  };
  return Object.assign({ id, page: 0, group: "font", bubble: id, size, step: 1, fit }, more && more.item);
};

test("a text has less room around it as it grows", () => {
  const room = Core.roomAt(oval(500, 500, 90, 120), 500, 500);
  const text = textOf(SENTENCE, 16);
  let before = Infinity;
  [0.75, 1, 1.25, 1.5, 2].forEach((k) => {
    const clear = Core.bestAt(text, room, k).clear;
    assert.ok(clear <= before + 0.5, `scale ${k}: ${clear} after ${before}`);
    before = clear;
  });
  assert.ok(Core.bestAt(text, room, 1).clear > 16 * 0.3, "16 px fits an oval 180 by 240");
  assert.strictEqual(Core.bestAt(text, room, 4).clear, -1, "64 px does not go in");
});

test("a tall bubble takes more lines than a wide one", () => {
  const text = textOf(SENTENCE, 16);
  const tall = Core.bestAt(text, Core.roomAt(oval(500, 500, 70, 170), 500, 500), 1);
  const wide = Core.bestAt(text, Core.roomAt(oval(500, 500, 190, 70), 500, 500), 1);
  assert.ok(tall.n > wide.n, `${tall.n} lines in the tall one, ${wide.n} in the wide one`);
});

test("the lines chosen stay within the bubble, the widest in its middle", () => {
  const room = Core.roomAt(oval(500, 500, 100, 110), 500, 500);
  const text = textOf(SENTENCE, 16);
  const best = Core.bestAt(text, room, 1);
  const lines = Core.breaksFor(text, room, 1, best.n, best.clear * 0.8);
  assert.ok(lines, "some lines are found");
  assert.strictEqual(lines.ends[lines.ends.length - 1], SENTENCE.length, "every word is on a line");
  const caps = Core.capsOf(room, lines.bands, 0);
  lines.widths.forEach((width, i) => assert.ok(width <= caps[i], `line ${i + 1} is ${width} wide in ${caps[i]}`));
  const middle = Math.max(...lines.widths.slice(1, -1));
  assert.ok(middle >= lines.widths[0] && middle >= lines.widths[lines.widths.length - 1], "the first and last lines aren't the widest");
  assert.ok(Core.clearWith(text, room, 1, lines.ends) >= best.clear * 0.8 - 0.5, "they are as clear of the wall as asked");
});

test("a word is only cut where it says it can be, and the hyphen takes room", () => {
  const room = Core.roomAt(oval(500, 500, 45, 200), 500, 500);
  const whole = { words: [{ w: 120, gap: 0, hy: false }], hyphen: 6, lead: 19, asc: 12, desc: 1 };
  assert.strictEqual(Core.bestAt(whole, room, 1).clear, -1, "a word wider than the bubble doesn't go in");
  const cut = { words: [{ w: 60, gap: 0, hy: true }, { w: 60, gap: 0, hy: false }], hyphen: 6, lead: 19, asc: 12, desc: 1 };
  const best = Core.bestAt(cut, room, 1);
  assert.strictEqual(best.n, 2, "cut in two, it does");
  assert.strictEqual(Core.widthOf(cut, 0, 1), 66, "the first half has its hyphen");
  assert.strictEqual(Core.widthOf(cut, 0, 2), 120, "the whole word has none");
});

test("in a bubble with two texts, each has the part nearer to its own letters", () => {
  const bubble = oval(500, 500, 200, 80);
  const left = { left: 380, right: 480, top: 470, bottom: 530 };
  const right = { left: 520, right: 620, top: 470, bottom: 530 };
  const alone = Core.roomAt(bubble, 430, 500);
  const shared = Core.roomAt(bubble, 430, 500, left, [right]);
  const at = 500 - bubble.top;
  assert.ok(shared.half[at] < alone.half[at], "the other text takes room away");
  assert.ok(Math.abs(shared.half[at] - 70) <= 1, `its part ends halfway to the other text (${shared.half[at]})`);
  assert.ok(Core.roomAt(bubble, 430, 500, left, [right], 10).half[at] > shared.half[at], "and a little further when some is lent");
  assert.ok(Core.clearOfRect(bubble, left, left, [right]) > 0, "its own box is in its part");
});

// Twenty-four bubbles of about one size, and the size they call for: what a typesetter would
// have set their texts at
const ordinary = (size, count) => {
  const items = [];
  for (let i = 0; i < (count || 24); i++) items.push(itemOf(i, size, 85 + (i % 5) * 6, 110 + (i % 4) * 8));
  return items;
};
const CALLED = Core.sizesFor(ordinary(8)).bases.get("font").size;
const sizeOf = (sizes, item) => (sizes.has(item.id) ? sizes.get(item.id).size : item.size);
// A bubble the sentence doesn't fit in at the size called for, and does `steps` sizes under it
const smallBubble = (steps) => {
  for (let rx = 110; rx > 30; rx--) {
    const item = itemOf("probe", CALLED, rx, rx * 1.3);
    if (item.fit(CALLED) < Core.RULES.tight && item.fit(CALLED - steps) >= Core.RULES.tight) return [rx, rx * 1.3];
  }
  throw new Error("no such bubble");
};

test("a size far too small, or far too large, comes to what the bubbles call for", () => {
  const large = Core.sizesFor(ordinary(40)).bases.get("font").size;
  assert.ok(CALLED > 12 && CALLED < 26, `from 8: ${CALLED}`);
  assert.ok(Math.abs(CALLED - large) <= 2, `the same from 40: ${large}`);
  assert.strictEqual(Core.sizesFor(ordinary(CALLED)).bases.get("font").size, CALLED, "and that size is then kept");
});

test("a size near the one called for is kept: it was chosen", () => {
  [CALLED - 2, CALLED - 1, CALLED].forEach((size) => {
    const { sizes, bases } = Core.sizesFor(ordinary(size));
    assert.strictEqual(bases.get("font").size, size, `${size} stays`);
    ordinary(size).forEach((item) => assert.strictEqual(sizes.get(item.id).size, size));
  });
});

test("only the small bubbles go down, and they share one size", () => {
  const [rx, ry] = smallBubble(2);
  const items = ordinary(CALLED).concat([itemOf("s1", CALLED, rx, ry), itemOf("s2", CALLED, rx - 1, ry)]);
  const { sizes, bases } = Core.sizesFor(items);
  assert.strictEqual(bases.get("font").size, CALLED, "the font keeps its size");
  for (let i = 0; i < 24; i++) assert.strictEqual(sizes.get(i).size, CALLED);
  assert.ok(sizes.get("s1").size < CALLED && sizes.get("s2").size < CALLED, "the two small bubbles are smaller");
  assert.strictEqual(sizes.get("s1").size, sizes.get("s2").size, "and share one size");
  assert.ok(sizes.get("s1").size >= CALLED * 0.7 - 1, "not under the floor");
});

test("a second time changes nothing", () => {
  const items = ordinary(9).concat([itemOf("small", 9, ...smallBubble(2))]);
  const first = Core.sizesFor(items).sizes;
  const again = items.map((item) => Object.assign({}, item, { size: sizeOf(first, item) }));
  const second = Core.sizesFor(again).sizes;
  again.forEach((item) => assert.strictEqual(sizeOf(second, item), item.size, `text ${item.id}`));
});

test("a font set at every size is left alone, and so is a text made larger on purpose", () => {
  const shouts = [22, 31, 44, 27, 38, 52].map((size, i) => itemOf("s" + i, size, 60, 60, { item: { group: "shout" } }));
  const loud = itemOf("loud", Math.round(CALLED * 1.5), 95, 125);
  const { sizes, bases } = Core.sizesFor(ordinary(CALLED).concat(shouts, [loud]));
  shouts.forEach((item) => assert.ok(!sizes.has(item.id), "a shout has no size given"));
  assert.ok(!bases.has("shout"), "its font has none either");
  assert.ok(!sizes.has("loud"), "the larger text of the ordinary font neither");
  assert.strictEqual(sizes.get(0).size, CALLED);
});

test("the two texts of one bubble have one size", () => {
  const items = ordinary(CALLED).concat([itemOf("a", CALLED, 95, 125, { item: { bubble: "double" } }), itemOf("b", CALLED, ...smallBubble(2), { item: { bubble: "double" } })]);
  const { sizes } = Core.sizesFor(items);
  assert.ok(sizes.get("b").size < CALLED, "the one in the small half is smaller");
  assert.strictEqual(sizes.get("a").size, sizes.get("b").size, "and the other follows it");
});

test("what goes in its bubble at no size is left as it is", () => {
  const { sizes } = Core.sizesFor(ordinary(CALLED).concat([itemOf("lost", CALLED, 95, 125, { item: { fit: () => -1 } })]));
  assert.ok(!sizes.has("lost"));
});

test("a page of small bubbles goes down a step, all of it", () => {
  const items = ordinary(CALLED);
  const [rx, ry] = smallBubble(1);
  for (let i = 0; i < 6; i++) items.push(itemOf("p" + i, CALLED, i < 4 ? rx : 95, i < 4 ? ry : 125, { item: { page: 1 } }));
  const { sizes } = Core.sizesFor(items);
  const page = items.filter((item) => item.page === 1).map((item) => sizes.get(item.id).size);
  assert.ok(Math.max(...page) < CALLED, `the texts that would fit come down too (${page.join(" ")})`);
  assert.ok(Math.max(...page) >= CALLED - 2, "by two steps at most");
  assert.strictEqual(sizes.get(0).size, CALLED, "the other page keeps the font's size");
});

test("sizes in disorder around one size come to one size", () => {
  // A page lettered a size at a time: a step or two over and under what its bubbles call for
  const items = ordinary(CALLED).map((item, i) => Object.assign(item, { size: CALLED + [0, -1, 1, -2, 2, 1, -1][i % 7] }));
  const { sizes, bases } = Core.sizesFor(items);
  assert.ok(bases.has("font"), "the font has a size, though no size has most of its texts");
  const set = new Set(items.map((item) => sizeOf(sizes, item)));
  assert.strictEqual(set.size, 1, `one size for all (${Array.from(set).join(" ")})`);
  assert.ok(Math.abs(bases.get("font").size - CALLED) <= 1, "the one in their middle");
});

test("sizes from one to twice as much are not in disorder: they stay", () => {
  const items = ordinary(CALLED, 12).map((item, i) => Object.assign(item, { size: Math.round(CALLED * [0.7, 0.85, 1, 1.2, 1.45, 1.7][i % 6]) }));
  const { sizes, bases } = Core.sizesFor(items);
  assert.ok(!bases.has("font"));
  assert.strictEqual(sizes.size, 0);
});

test("the room asked for is a size a step: airier one under, fuller one over", () => {
  // Bubbles of many sizes, as a chapter has them: a size a step is then there to be found
  const chapter = (size) => {
    const items = [];
    for (let i = 0; i < 60; i++) items.push(itemOf(i, size, 70 + (i % 12) * 5, 95 + (i % 9) * 7));
    return items;
  };
  const found = (room, size) => Core.sizesFor(chapter(size), { room, refit: true }).bases.get("font").size;
  const balanced = found(0, 8);
  [-2, -1, 1, 2].forEach((room) => assert.strictEqual(found(room, 8), balanced - room, `room ${room}, from texts far too small`));
  [-1, 1].forEach((room) => assert.strictEqual(found(room, balanced), balanced - room, `room ${room}, from the size called for`));
  // The share of the usual room it came to: under 1 for fuller bubbles, over it for airier ones
  const airOf = (room) => Core.sizesFor(chapter(balanced), { room, refit: true }).air;
  assert.strictEqual(airOf(0), 1);
  assert.ok(airOf(-2) < airOf(-1) && airOf(-1) < 1 && 1 < airOf(1) && airOf(1) < airOf(2), [-2, -1, 1, 2].map(airOf).join(" "));
});

test("without being asked to find the sizes again, a size near enough is kept in any room", () => {
  [-1, 1].forEach((room) => {
    const { bases } = Core.sizesFor(ordinary(CALLED), { room });
    assert.strictEqual(bases.get("font").size, CALLED, `room ${room}`);
  });
});

test("a size found for the room asked goes for the chapter's other pages", () => {
  // A page brought to the airier size, the others still at the size they had: the others follow
  const items = ordinary(CALLED, 30).map((item, i) => Object.assign(item, { page: i < 8 ? 0 : 1 }));
  const airier = Core.sizesFor(items, { room: 1, refit: true });
  const size = airier.bases.get("font").size;
  assert.ok(size < CALLED, `${size} under ${CALLED}`);
  const after = ordinary(CALLED, 30).map((item, i) => (i < 8 ? Object.assign(itemOf(i, size, 85 + (i % 5) * 6, 110 + (i % 4) * 8), { page: 0 }) : Object.assign(item, { page: 1 })));
  const kept = Core.sizesFor(after, { air: airier.air });
  assert.strictEqual(kept.bases.get("font").size, CALLED, "alone, most of the chapter says the size it has");
  const followed = Core.sizesFor(after, { air: airier.air, fitted: { font: size } });
  assert.strictEqual(followed.bases.get("font").size, size, "told the size found, it takes it");
  after.forEach((item) => assert.ok(sizeOf(followed.sizes, item) <= size));
});

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `\n${failed} of ${results.length} failed` : `\nall ${results.length} passed`);
process.exit(failed ? 1 : 0);
