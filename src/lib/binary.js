// Text <-> binary. Text is encoded as UTF-8, one space-separated 8-bit group
// per byte, so emoji and accented letters round-trip (they just take 2-4
// groups each).

function encode(text) {
  return [...new TextEncoder().encode(text)].map((byte) => byte.toString(2).padStart(8, "0")).join(" ");
}

// Accepts groups with or without spaces/newlines between them. Returns null
// if the input isn't purely 0/1 in whole bytes, so callers can say so instead
// of printing garbage.
function decode(binary) {
  const bits = binary.replace(/\s+/g, "");
  if (!bits || /[^01]/.test(bits) || bits.length % 8 !== 0) return null;
  const bytes = bits.match(/.{8}/g).map((group) => parseInt(group, 2));
  return new TextDecoder().decode(new Uint8Array(bytes));
}

module.exports = { encode, decode };
