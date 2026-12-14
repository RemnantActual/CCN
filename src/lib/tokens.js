const crypto = require("crypto");
const db = require("../db/db");
const config = require("../config");
const { effectiveIntervalHours } = require("./checkins");

// Token economy: balances, fusion, and the spend/refund primitives rewards
// and orders build on. No Discord calls in here -- every function is
// synchronous better-sqlite3, so callers can use it before their first ack.
//
// Every balance change goes through a transaction that also writes a
// token_ledger row. Spends use a conditional "amount >= ?" UPDATE and roll
// the whole transaction back if any input is short, so a token can never be
// spent twice or go negative, however fast the buttons are pressed.

// Display order: tier I, tier II, tier III.
const TOKENS = [
  { key: "red", label: "Red", tier: 1 },
  { key: "green", label: "Green", tier: 1 },
  { key: "blue", label: "Blue", tier: 1 },
  { key: "yellow", label: "Yellow", tier: 2 },
  { key: "cyan", label: "Cyan", tier: 2 },
  { key: "magenta", label: "Magenta", tier: 2 },
  { key: "spectrum", label: "Full Spectrum", tier: 3 }
];
const TOKEN_KEYS = TOKENS.map((t) => t.key);
const TIER_LABELS = { 1: "Tier I · Primary", 2: "Tier II · Secondary", 3: "Tier III" };

// Every Full Spectrum recipe costs exactly one of each primary, whichever
// way it's assembled.
const RECIPES = [
  { key: "yellow", inputs: { red: 1, green: 1 }, output: "yellow" },
  { key: "cyan", inputs: { green: 1, blue: 1 }, output: "cyan" },
  { key: "magenta", inputs: { red: 1, blue: 1 }, output: "magenta" },
  { key: "rgb", inputs: { red: 1, green: 1, blue: 1 }, output: "spectrum" },
  { key: "yellow-blue", inputs: { yellow: 1, blue: 1 }, output: "spectrum" },
  { key: "cyan-red", inputs: { cyan: 1, red: 1 }, output: "spectrum" },
  { key: "magenta-green", inputs: { magenta: 1, green: 1 }, output: "spectrum" }
];

const label = (key) => TOKENS.find((t) => t.key === key)?.label ?? key;

// "<:RedToken:123>" for message text.
function emoji(key) {
  const e = config.tokens?.emojis?.[key];
  return e ? `<:${e.name}:${e.id}>` : "";
}

// { id, name } for ButtonBuilder.setEmoji.
function buttonEmoji(key) {
  const e = config.tokens?.emojis?.[key];
  return e ? { id: e.id, name: e.name } : undefined;
}

function getBalances(discordId) {
  const balances = Object.fromEntries(TOKEN_KEYS.map((k) => [k, 0]));
  for (const row of db.prepare("SELECT token, amount FROM token_balances WHERE discord_id = ?").all(discordId)) {
    if (row.token in balances) balances[row.token] = row.amount;
  }
  return balances;
}

function getBalance(discordId, token) {
  return db.prepare("SELECT amount FROM token_balances WHERE discord_id = ? AND token = ?").get(discordId, token)?.amount ?? 0;
}

const creditStmt = db.prepare(
  "INSERT INTO token_balances (discord_id, token, amount) VALUES (?, ?, ?) ON CONFLICT(discord_id, token) DO UPDATE SET amount = amount + excluded.amount"
);
const debitStmt = db.prepare("UPDATE token_balances SET amount = amount - ? WHERE discord_id = ? AND token = ? AND amount >= ?");
const ledgerStmt = db.prepare(
  "INSERT INTO token_ledger (discord_id, token, delta, balance_after, reason, actor_id, ref) VALUES (?, ?, ?, ?, ?, ?, ?)"
);

class InsufficientTokens extends Error {}

// Raw building blocks; only call inside a transaction.
function credit(discordId, token, amount, meta) {
  creditStmt.run(discordId, token, amount);
  ledgerStmt.run(discordId, token, amount, getBalance(discordId, token), meta.reason, meta.actorId ?? null, meta.ref ?? null);
}
function debit(discordId, token, amount, meta) {
  if (debitStmt.run(amount, discordId, token, amount).changes !== 1) throw new InsufficientTokens(token);
  ledgerStmt.run(discordId, token, -amount, getBalance(discordId, token), meta.reason, meta.actorId ?? null, meta.ref ?? null);
}

function assertToken(token) {
  if (!TOKEN_KEYS.includes(token)) throw new Error(`Unknown token: ${token}`);
}

// Admin grant. Returns the new balance.
const grant = db.transaction((discordId, token, amount, meta) => {
  assertToken(token);
  if (amount > 0) credit(discordId, token, amount, meta);
  return getBalance(discordId, token);
});

// Admin remove, capped at the current balance. Returns { removed, capped, balance }.
const remove = db.transaction((discordId, token, amount, meta) => {
  assertToken(token);
  const removed = Math.min(amount, getBalance(discordId, token));
  if (removed > 0) debit(discordId, token, removed, meta);
  return { removed, capped: removed < amount, balance: getBalance(discordId, token) };
});

// Credits several tokens at once, e.g. an order's reward { red: 2, blue: 1 }.
const grantMany = db.transaction((discordId, amounts, meta) => {
  for (const [token, amount] of Object.entries(amounts)) {
    assertToken(token);
    if (amount > 0) credit(discordId, token, amount, meta);
  }
});

// Spends every token in cost or none of them. Returns false if short.
function spend(discordId, cost, meta) {
  try {
    db.transaction(() => {
      for (const [token, amount] of Object.entries(cost)) {
        assertToken(token);
        if (amount > 0) debit(discordId, token, amount, meta);
      }
    })();
    return true;
  } catch (err) {
    if (err instanceof InsufficientTokens) return false;
    throw err;
  }
}

// Spends several costs, each with its own ledger reason, all or nothing.
// parts: [[cost, meta], ...]. Returns false if short.
function spendMany(discordId, parts) {
  try {
    db.transaction(() => {
      for (const [cost, meta] of parts) {
        for (const [token, amount] of Object.entries(cost)) {
          assertToken(token);
          if (amount > 0) debit(discordId, token, amount, meta);
        }
      }
    })();
    return true;
  } catch (err) {
    if (err instanceof InsufficientTokens) return false;
    throw err;
  }
}

// What each token is made of, in primaries. Fusion is exact (a secondary is
// two primaries, Full Spectrum is all three), so any two prices can be
// compared by counting primaries.
const PRIMARY_PARTS = {
  red: ["red"],
  green: ["green"],
  blue: ["blue"],
  yellow: ["red", "green"],
  cyan: ["green", "blue"],
  magenta: ["red", "blue"],
  spectrum: ["red", "green", "blue"]
};

function toPrimaries(cost) {
  const p = { red: 0, green: 0, blue: 0 };
  for (const [token, amount] of Object.entries(cost)) for (const part of PRIMARY_PARTS[token] ?? []) p[part] += amount;
  return p;
}

// Primaries back to the fewest tokens: Full Spectrum first, then
// secondaries, then whatever primaries are left.
function fromPrimaries({ red, green, blue }) {
  const out = {};
  const add = (token, n) => n > 0 && (out[token] = (out[token] ?? 0) + n);
  const spectrum = Math.min(red, green, blue);
  add("spectrum", spectrum);
  let [r, g, b] = [red - spectrum, green - spectrum, blue - spectrum];
  const yellow = Math.min(r, g);
  add("yellow", yellow);
  r -= yellow;
  g -= yellow;
  const cyan = Math.min(g, b);
  add("cyan", cyan);
  g -= cyan;
  b -= cyan;
  const magenta = Math.min(r, b);
  add("magenta", magenta);
  r -= magenta;
  b -= magenta;
  add("red", r);
  add("green", g);
  add("blue", b);
  return out;
}

// Trading oldCost for newCost: { pay, refund }, either or both empty.
// Basic Kiroshi (Yellow) -> Sentry (Full Spectrum) pays one Blue, because
// Yellow + Blue fuses to Full Spectrum.
function costDifference(oldCost, newCost) {
  const [o, n] = [toPrimaries(oldCost), toPrimaries(newCost)];
  const pay = {};
  const refund = {};
  for (const k of ["red", "green", "blue"]) {
    pay[k] = Math.max(0, n[k] - o[k]);
    refund[k] = Math.max(0, o[k] - n[k]);
  }
  return { pay: fromPrimaries(pay), refund: fromPrimaries(refund) };
}

const isEmpty = (amounts) => !Object.values(amounts).some((n) => n > 0);

// "1 Full Spectrum, 1 Blue" for places custom emoji don't render (select menus).
function formatPlain(amounts) {
  return (
    Object.entries(amounts)
      .filter(([, n]) => n > 0)
      .map(([token, n]) => `${n} ${label(token)}`)
      .join(", ") || "nothing"
  );
}

const canAfford = (balances, cost) => Object.entries(cost).every(([token, amount]) => (balances[token] ?? 0) >= amount);

// Fuses one recipe atomically. Returns false if the member can't afford it.
function fuse(discordId, recipeKey) {
  const recipe = RECIPES.find((r) => r.key === recipeKey);
  if (!recipe) throw new Error(`Unknown recipe: ${recipeKey}`);
  try {
    db.transaction(() => {
      const meta = { reason: "fusion", actorId: discordId, ref: recipe.key };
      for (const [token, amount] of Object.entries(recipe.inputs)) debit(discordId, token, amount, meta);
      credit(discordId, recipe.output, 1, meta);
    })();
    return true;
  } catch (err) {
    if (err instanceof InsufficientTokens) return false;
    throw err;
  }
}

// Check-in reward: one random Tier I token, at most once per check-in
// window (the member's own interval, default 24h, floored at 1h so an admin
// override of 0 can't make it farmable). Returns { token, emoji, label } when
// paid, or { nextAt } (ms epoch) when the window hasn't reset yet.
const rewardCheckin = db.transaction((discordId) => {
  const userRow = db.prepare("SELECT checkin_interval_hours FROM users WHERE discord_id = ?").get(discordId);
  const windowMs = Math.max(1, effectiveIntervalHours(userRow)) * 3600e3;
  const last = db
    .prepare("SELECT created_at FROM token_ledger WHERE discord_id = ? AND reason = 'checkin_reward' ORDER BY id DESC LIMIT 1")
    .get(discordId);
  if (last) {
    const nextAt = new Date(last.created_at + "Z").getTime() + windowMs;
    if (Date.now() < nextAt) return { token: null, nextAt };
  }
  const primaries = TOKENS.filter((t) => t.tier === 1);
  const pick = primaries[crypto.randomInt(primaries.length)];
  credit(discordId, pick.key, 1, { reason: "checkin_reward", actorId: null, ref: null });
  return { token: pick.key, emoji: emoji(pick.key), label: pick.label };
});

// Referral rewards, paid to whoever invited inviteeId. Each milestone pays
// once ever: the conditional UPDATE claims it, and only a successful claim
// credits anything, so a duplicate event (or a restart catch-up racing a live
// event) can't double-pay. Picks are independent, so two of the same colour
// can come up. Returns { inviterId, milestone, amounts } or null.
const REFERRAL_REWARDS = {
  join: { tier: 1, count: 2 },
  cognizant: { tier: 2, count: 2 },
  trusted: { tier: 3, count: 1 }
};
const rewardReferral = db.transaction((inviteeId, milestone) => {
  const reward = REFERRAL_REWARDS[milestone];
  if (!reward) throw new Error(`Unknown referral milestone: ${milestone}`);
  const claimed = db
    .prepare(
      `UPDATE referrals SET ${milestone}_paid_at = datetime('now')
       WHERE invitee_id = ? AND inviter_id IS NOT NULL AND ${milestone}_paid_at IS NULL`
    )
    .run(inviteeId);
  if (claimed.changes !== 1) return null;
  const { inviter_id: inviterId } = db.prepare("SELECT inviter_id FROM referrals WHERE invitee_id = ?").get(inviteeId);
  const pool = TOKENS.filter((t) => t.tier === reward.tier);
  const amounts = {};
  for (let i = 0; i < reward.count; i++) {
    const pick = pool[crypto.randomInt(pool.length)].key;
    amounts[pick] = (amounts[pick] ?? 0) + 1;
  }
  const meta = { reason: `referral_${milestone}`, actorId: null, ref: inviteeId };
  for (const [token, amount] of Object.entries(amounts)) credit(inviterId, token, amount, meta);
  return { inviterId, milestone, amounts };
});

// "<:Red:..> 2  <:Blue:..> 1"
function formatAmounts(amounts) {
  return Object.entries(amounts)
    .filter(([, n]) => n > 0)
    .map(([token, n]) => `${emoji(token)} ${n} ${label(token)}`)
    .join(" · ");
}

function recipeLabel(recipe) {
  return `${Object.keys(recipe.inputs).map(label).join(" + ")} → ${label(recipe.output)}`;
}

// Balance grouped by tier, one line per tier.
function formatBalances(balances) {
  return [1, 2, 3]
    .map((tier) => {
      const cells = TOKENS.filter((t) => t.tier === tier).map((t) => `${emoji(t.key)} **${balances[t.key]}** ${t.label}`);
      return `**${TIER_LABELS[tier]}:** ${cells.join("  ")}`;
    })
    .join("\n");
}

module.exports = {
  TOKENS,
  TOKEN_KEYS,
  RECIPES,
  label,
  emoji,
  buttonEmoji,
  getBalances,
  getBalance,
  grant,
  remove,
  grantMany,
  spend,
  spendMany,
  costDifference,
  isEmpty,
  formatPlain,
  canAfford,
  fuse,
  formatAmounts,
  formatBalances,
  recipeLabel,
  rewardCheckin,
  rewardReferral,
  REFERRAL_REWARDS
};
