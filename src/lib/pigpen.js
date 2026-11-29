// Pigpen (Freemason) cipher — text-glyph encoder/decoder.
//
// Uses box-drawing characters for the two 3x3 grids (their arms literally
// match the grid lines that surround each letter) and simple wedge glyphs
// for the two X-crosses.
//
// Grid 1 (no dot):  A=┌ B=┬ C=┐ / D=├ E=┼ F=┤ / G=└ H=┴ I=┘
// Grid 2 (dot):     J=•┌ K=•┬ L=•┐ / M=•├ N=•┼ O=•┤ / P=•└ Q=•┴ R=•┘
// X 1 (no dot):     S=V  T=>  U=<  V=^
// X 2 (dot):        W=•V X=•> Y=•< Z=•^
//
// Encoded output format:
//   - letters within a word are separated by single spaces
//   - words are separated by " / "
//   - anything that isn't A-Z is passed through unchanged (numbers,
//     punctuation, emoji, etc.) as its own "word" so it doesn't get
//     swallowed by the letter-spacing logic

const LETTER_TO_GLYPH = {
  A: "┌", B: "┬", C: "┐",
  D: "├", E: "┼", F: "┤",
  G: "└", H: "┴", I: "┘",
  J: "•┌", K: "•┬", L: "•┐",
  M: "•├", N: "•┼", O: "•┤",
  P: "•└", Q: "•┴", R: "•┘",
  S: "V", T: ">", U: "<", V: "^",
  W: "•V", X: "•>", Y: "•<", Z: "•^"
};

// Build the reverse lookup once
const GLYPH_TO_LETTER = Object.fromEntries(
  Object.entries(LETTER_TO_GLYPH).map(([letter, glyph]) => [glyph, letter])
);

// Encode plain text into pigpen glyph notation.
function encode(text) {
  const words = text.trim().split(/\s+/);

  return words
    .map((word) => {
      const glyphs = [];
      for (const ch of word) {
        const upper = ch.toUpperCase();
        if (LETTER_TO_GLYPH[upper]) {
          glyphs.push(LETTER_TO_GLYPH[upper]);
        } else {
          // non-letter char (punctuation, digit, emoji) — pass through
          glyphs.push(ch);
        }
      }
      return glyphs.join(" ");
    })
    .join(" / ");
}

// Decode pigpen glyph notation back into plain text. Expects the same
// format encode() produces: letters space-separated, words separated by " / ".
function decode(glyphText) {
  const words = glyphText.split("/").map((w) => w.trim());

  return words
    .map((word) => {
      const tokens = word.split(/\s+/).filter(Boolean);
      return tokens
        .map((token) => GLYPH_TO_LETTER[token] ?? token)
        .join("");
    })
    .join(" ");
}

module.exports = { encode, decode };
