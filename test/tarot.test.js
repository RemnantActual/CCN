const test = require("node:test");
const assert = require("node:assert/strict");
const { DECKS, UPRIGHT_BLOCKERS, patterns } = require("../src/lib/tarot");
const { withTradSuit } = require("../src/lib/hubs/menu/revelation");

const card = (deck, name, reversed = false) => {
  const c = DECKS[deck].find((x) => x.name === name);
  assert.ok(c, `${name} not in ${deck}`);
  return { ...c, reversed };
};
const reading = (...cards) => patterns(cards.map(withTradSuit));

test("every blocker key is a real traditional card name", () => {
  const names = new Set(DECKS.hexcode.map((c) => c.name));
  for (const key of Object.keys(UPRIGHT_BLOCKERS)) assert.ok(names.has(key), key);
});

test("(a) three upright non-blockers keep the flowing line", () => {
  const notes = reading(card("hexcode", "ACE OF CUPS"), card("audit", "THREE OF BODY"), card("hexcode", "THE STAR"));
  assert.ok(notes.includes("All three are right side up: things are flowing, nothing is blocking you."));
});

test("(b) Three of Body / Six of Cups / Two of Mind names the Two of Mind as the gate", () => {
  const notes = reading(card("audit", "THREE OF BODY"), card("hexcode", "SIX OF CUPS"), card("audit", "TWO OF MIND"));
  assert.deepEqual(notes, ["All three are right side up. The flow is real, but the Two of Mind is a gate: a choice you're avoiding."]);
});

test("(c) two upright blockers are both named, in draw order", () => {
  const notes = reading(card("hexcode", "TEN OF WANDS"), card("hexcode", "ACE OF CUPS"), card("audit", "THE DROWNED"));
  assert.ok(notes.includes(
    "All three are right side up. The flow is real, but there are gates: the Ten of Wands (carrying too much) and the Drowned (forced pause)."
  ));
  assert.ok(!notes.some((n) => n.includes("nothing is blocking you")));
});

test("(d) a reversed blocker uses the existing reversed logic only", () => {
  // Same shape with a reversed non-blocker of the same suit, for comparison.
  const before = reading(card("hexcode", "ACE OF CUPS"), card("hexcode", "SIX OF SWORDS", true), card("hexcode", "THE STAR"));
  const withBlocker = reading(card("hexcode", "ACE OF CUPS"), card("audit", "TWO OF MIND", true), card("hexcode", "THE STAR"));
  assert.deepEqual(withBlocker, before);
  assert.ok(!withBlocker.some((n) => n.includes("gate")));
});

test("Death alone keeps the upheaval line; the Tower is a gate", () => {
  const death = reading(card("hexcode", "DEATH"), card("hexcode", "ACE OF CUPS"), card("hexcode", "THE STAR"));
  assert.ok(death.includes("All three are right side up: what's coming isn't resisted. It arrives on schedule."));
  const tower = reading(card("hexcode", "THE TOWER"), card("hexcode", "ACE OF CUPS"), card("hexcode", "THE STAR"));
  assert.ok(tower.includes("All three are right side up. The flow is real, but the Tower is a gate: collapse before rebuild."));
});
