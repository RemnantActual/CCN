const path = require("path");
const crypto = require("crypto");
const DECKS = require("./tarotDecks.json");

// Draw logic for the /m Tarot buttons (see src/lib/hubs/menu/tarot.js). Uses crypto.randomInt,
// not Math.random, so a spread can't be called rigged. Card images live in
// assets/tarot/<deck>/NN.jpg, with a pre-rotated NN_r.jpg for reversed draws
// (no image library needed at runtime).

const DECK_META = {
  hexcode: { label: "HEXCODE", color: 0xb57cff },
  audit: { label: "THE AUDIT", color: 0x3dff8a }
};

const SPREADS = {
  ppf: ["PAST", "PRESENT", "FUTURE"],
  soa: ["SITUATION", "OBSTACLE", "ADVICE"],
  mbs: ["MIND", "BODY", "SOUL"]
};

const ASSETS = path.join(__dirname, "..", "..", "assets", "tarot");

function draw(deckKey = "hexcode", count = 3) {
  const deck = DECKS[deckKey];
  if (!deck) throw new Error(`Unknown tarot deck: ${deckKey}`);
  const idx = deck.map((_, i) => i);
  for (let i = 0; i < count; i++) {
    const j = i + crypto.randomInt(idx.length - i);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.slice(0, count).map((i) => {
    const reversed = crypto.randomInt(2) === 1;
    const card = deck[i];
    return {
      ...card,
      index: i,
      reversed,
      meaning: reversed ? card.rv : card.up,
      image: path.join(ASSETS, deckKey, `${String(i).padStart(2, "0")}${reversed ? "_r" : ""}.jpg`)
    };
  });
}

// What a repeated suit is "about", in plain words.
const SUIT_THEME = {
  WANDS: "it's about drive, passion and getting things moving",
  CUPS: "it's about feelings and relationships",
  SWORDS: "it's about thoughts, decisions and conflict",
  PENTACLES: "it's about money, work and practical stuff",
  SIGNAL: "it's about drive, passion and getting things moving",
  SOUL: "it's about feelings and relationships",
  MIND: "it's about thoughts, decisions and conflict",
  BODY: "it's about money, work and practical stuff"
};

// Death, the Devil and the Tower (by number, so AUDIT's renames count too):
// upright, these don't mean "nothing is blocking you" -- they ARE the break.
const UPHEAVAL_NUMS = new Set(["XIII", "XV", "XVI"]);
const isUpheaval = (c) => c.arcana === "major" && UPHEAVAL_NUMS.has(c.num);

// Cards whose UPRIGHT meaning is itself a block, so an all-upright spread
// containing one isn't "nothing is blocking you". Keyed by traditional name
// (AUDIT cards carry it in `trad`, HEXCODE's name already is it); the value is
// the gate phrase used in the reading.
const UPRIGHT_BLOCKERS = {
  "TWO OF SWORDS": "a choice you're avoiding",
  "THREE OF SWORDS": "a wound still open",
  "EIGHT OF SWORDS": "a trap that's mostly in your head",
  "NINE OF SWORDS": "worry running the show",
  "TEN OF SWORDS": "something that has to end first",
  "FOUR OF PENTACLES": "holding on too tight",
  "FIVE OF PENTACLES": "running on empty",
  "FIVE OF CUPS": "grief you haven't turned from",
  "FIVE OF WANDS": "friction in the way",
  "TEN OF WANDS": "carrying too much",
  "THE HANGED MAN": "forced pause",
  "THE DEVIL": "something you're chained to",
  "THE TOWER": "collapse before rebuild"
};

// "TWO OF MIND" -> "the Two of Mind", "THE DROWNED" -> "the Drowned".
function gateName(card) {
  const words = card.name.toLowerCase().replace(/^the /, "").split(" ");
  return "the " + words.map((w) => (w === "of" ? w : w[0].toUpperCase() + w.slice(1))).join(" ");
}

function joinList(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function uprightLine(cards) {
  const blockers = cards.filter((c) => UPRIGHT_BLOCKERS[c.trad || c.name]);
  if (blockers.length === 1) {
    const c = blockers[0];
    return `All three are right side up. The flow is real, but ${gateName(c)} is a gate: ${UPRIGHT_BLOCKERS[c.trad || c.name]}.`;
  }
  if (blockers.length > 1) {
    const gates = blockers.map((c) => `${gateName(c)} (${UPRIGHT_BLOCKERS[c.trad || c.name]})`);
    return `All three are right side up. The flow is real, but there are gates: ${joinList(gates)}.`;
  }
  return cards.some(isUpheaval)
    ? "All three are right side up: what's coming isn't resisted. It arrives on schedule."
    : "All three are right side up: things are flowing, nothing is blocking you.";
}

function patterns(cards) {
  const notes = [];
  const majors = cards.filter((c) => c.arcana === "major").length;
  const reversed = cards.filter((c) => c.reversed).length;
  const suits = {};
  for (const c of cards) if (c.suit) suits[c.suit] = (suits[c.suit] || 0) + 1;
  const dominant = Object.entries(suits).find(([, n]) => n >= 2);

  if (majors === 3) notes.push("All three are Major Arcana (the big cards): this is a turning point, not a passing thing.");
  else if (majors === 2) notes.push("Two of three are Major Arcana (the big cards): this outweighs the day-to-day.");
  if (dominant) notes.push(`${dominant[1]} cards from ${dominant[0]}: ${SUIT_THEME[dominant[0]] ?? "one theme keeps coming up"}.`);
  if (reversed === 3) notes.push("All three landed upside down: something is stuck, or you're fighting it from the inside.");
  else if (reversed === 2) notes.push("Two landed upside down: expect some pushback or delay, or something you haven't admitted to yourself.");
  else if (reversed === 0) notes.push(uprightLine(cards));
  return notes;
}

module.exports = { DECKS, DECK_META, SPREADS, UPRIGHT_BLOCKERS, draw, patterns };
