// Small shared randomization helper — nothing else in the codebase needed a
// shuffle/sample utility before (see phrases.js's plain Math.random() pick),
// but the games feature needs it twice: drawing an unused black-card prompt,
// and sampling a handful of perma-cards to offer as pick-instead-of-write
// options.

// Fisher-Yates partial shuffle: returns up to n random, non-repeating
// elements from array, in random order. Does not mutate the input. If
// array.length <= n, returns every element (shuffled).
function sampleWithoutReplacement(array, n) {
  const pool = [...array];
  const count = Math.min(n, pool.length);
  const result = [];

  for (let i = 0; i < count; i++) {
    const pickIndex = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[pickIndex]] = [pool[pickIndex], pool[i]];
    result.push(pool[i]);
  }

  return result;
}

module.exports = { sampleWithoutReplacement };
