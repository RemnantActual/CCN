const db = require("../db/db");
const config = require("../config");
const tokens = require("./tokens");
const { getMemberTier, tierRank } = require("./permissions");

// RP-only cyberware: a record of who has what installed. It has no stats.
//
// Cryo Storage: when chrome goes into an empty slot, the member either pays
// one Tier I token of their choice to keep the organic part in Cryo, or
// discards it for free. Cryo is what lets them sell the chrome later (full
// price back) and empty the slot; a discarded slot must stay chrome forever.
// Swapping one piece for another in a slot already chromed costs no Cryo fee:
// they pay, or get back, the difference between the two full prices.
// Chrome comes from a token reward or an admin. The catalog lives in
// config.json so a new piece is one line.
// One piece per slot is enforced by the table's primary key; the install cap
// and the slot check run in one transaction so a double submit can't beat them.

const SLOTS = [
  { key: "ocular", label: "Ocular", emoji: "👁️" },
  { key: "arms", label: "Arms", emoji: "🦾" },
  { key: "hands", label: "Hands", emoji: "🖐️" },
  { key: "nervous", label: "Nervous System", emoji: "⚡" },
  { key: "head", label: "Head", emoji: "🧠" },
  { key: "skeleton", label: "Skeleton", emoji: "🦴" },
  { key: "circulatory", label: "Circulatory System", emoji: "🫀" },
  { key: "skin", label: "Skin", emoji: "🛡️" },
  { key: "legs", label: "Legs", emoji: "🦿" }
];

// The cap scales with tier: maxInstalls is the base, maxInstallsByTier raises
// it for a tier and everyone above it (Council inherits Trusted Few's cap).
const MAX_INSTALLS = config.cyberware?.maxInstalls ?? 3;
const TIER_CAPS = config.cyberware?.maxInstallsByTier ?? {};

// Takes a GuildMember or a raw interaction member (see permissions.js).
// No member (DMs, uncached) gets the base cap.
function maxInstallsFor(member) {
  for (let i = tierRank(getMemberTier(member)); i >= 0; i--) {
    const cap = TIER_CAPS[config.TIER_ORDER[i]];
    if (cap != null) return cap;
  }
  return MAX_INSTALLS;
}
const CATALOG = config.cyberware?.catalog ?? [];

const slotInfo = (key) => SLOTS.find((s) => s.key === key);
const getItem = (id) => CATALOG.find((item) => item.id === id);

const selectInstalled = db.prepare("SELECT * FROM cyberware_installs WHERE discord_id = ? ORDER BY installed_at, slot");
const selectRoster = db.prepare("SELECT * FROM cyberware_installs ORDER BY discord_id, installed_at, slot");
const insertInstall = db.prepare(
  "INSERT INTO cyberware_installs (discord_id, slot, item_name, cryo) VALUES (?, ?, ?, ?)"
);
const updatePiece = db.prepare("UPDATE cyberware_installs SET item_name = ? WHERE discord_id = ? AND slot = ?");
const deleteInstall = db.prepare("DELETE FROM cyberware_installs WHERE discord_id = ? AND slot = ?");

const getInstalled = (discordId) => selectInstalled.all(discordId);
const getRoster = () => selectRoster.all();

// The item's name is stored rather than its id, so renaming or retiring a
// catalog entry never rewrites what someone already installed.
//
// checkInstall is also how rewards refuse a purchase before spending tokens.
function checkInstall(discordId, item, cap = MAX_INSTALLS) {
  const installed = getInstalled(discordId);
  if (installed.some((row) => row.slot === item.slot)) return "slot";
  if (installed.length >= cap) return "cap";
  return null;
}

// cryo: whether the organic part goes into Cryo Storage (the caller has
// already charged the fee). Admin-applied chrome gets Cryo for free.
const install = db.transaction((discordId, item, cap = MAX_INSTALLS, cryo = true) => {
  const reason = checkInstall(discordId, item, cap);
  if (reason) return { ok: false, reason };
  insertInstall.run(discordId, item.slot, item.name, cryo ? 1 : 0);
  return { ok: true };
});

// The Cryo fee is one Tier I token, the member's pick.
const CRYO_FEE_TOKENS = tokens.TOKENS.filter((t) => t.tier === 1).map((t) => t.key);

// A piece's full price is its reward's cost. Installed rows keep the name,
// so a piece that's been renamed or retired has no price (null) and can't be
// traded in or sold; an admin sorts those out.
const itemByName = (name) => CATALOG.find((item) => item.name === name) ?? null;
function priceOf(item) {
  if (!item) return null;
  return config.rewards?.find((r) => r.grants?.cyberware === item.id)?.cost ?? null;
}

const getSlot = (discordId, slot) => getInstalled(discordId).find((row) => row.slot === slot) ?? null;

// What a swap would cost, or { problem } if it can't happen.
function quoteSwap(discordId, newItem) {
  const row = getSlot(discordId, newItem.slot);
  if (!row) return { problem: "empty" };
  if (row.item_name === newItem.name) return { problem: "same" };
  const oldItem = itemByName(row.item_name);
  const [oldPrice, newPrice] = [priceOf(oldItem), priceOf(newItem)];
  if (!oldPrice || !newPrice) return { problem: "retired" };
  return { row, oldItem, ...tokens.costDifference(oldPrice, newPrice) };
}

// Trades the piece in newItem's slot for newItem. expectedOldId is the piece
// the member saw when they confirmed; if the slot changed since, nothing
// happens. Pay, refund and the swap commit together or not at all.
const swap = db.transaction((discordId, expectedOldId, newItem) => {
  const quote = quoteSwap(discordId, newItem);
  if (quote.problem) return { ok: false, reason: quote.problem };
  if (quote.oldItem.id !== expectedOldId) return { ok: false, reason: "changed" };
  const meta = { actorId: discordId, ref: `${quote.oldItem.id}>${newItem.id}` };
  if (!tokens.spend(discordId, quote.pay, { ...meta, reason: "cyber_swap" })) return { ok: false, reason: "tokens" };
  tokens.grantMany(discordId, quote.refund, { ...meta, reason: "cyber_swap_refund" });
  updatePiece.run(newItem.name, discordId, newItem.slot);
  return { ok: true, oldItem: quote.oldItem, pay: quote.pay, refund: quote.refund };
});

// Selling pulls the chrome, refunds its full price and puts the organic part
// back from Cryo, leaving the slot empty. Only Cryo slots can be sold.
function quoteSale(discordId, slot) {
  const row = getSlot(discordId, slot);
  if (!row) return { problem: "empty" };
  if (!row.cryo) return { problem: "discarded" };
  const item = itemByName(row.item_name);
  const price = priceOf(item);
  if (!price) return { problem: "retired" };
  return { row, item, refund: price };
}

const sell = db.transaction((discordId, expectedId, slot) => {
  const quote = quoteSale(discordId, slot);
  if (quote.problem) return { ok: false, reason: quote.problem };
  if (quote.item.id !== expectedId) return { ok: false, reason: "changed" };
  deleteInstall.run(discordId, slot);
  tokens.grantMany(discordId, quote.refund, { reason: "chrome_sale", actorId: discordId, ref: quote.item.id });
  return { ok: true, item: quote.item, refund: quote.refund };
});

const TRADE_PROBLEMS = {
  empty: "That slot has no chrome in it.",
  same: "That piece is already installed.",
  retired: "That piece isn't in the catalog anymore, so it has no trade-in value. Ask an admin.",
  discarded: "That slot's organic part was discarded, so it has to stay chrome. You can still swap it.",
  changed: "Your chrome changed since you looked. Nothing happened, check it again.",
  tokens: "You don't have the tokens for that anymore."
};
const tradeProblem = (reason) => TRADE_PROBLEMS[reason] ?? "That didn't go through.";

const installProblem = (reason, cap = MAX_INSTALLS) => (reason === "slot" ? "That slot already has chrome in it." : `That's the ${cap}-piece limit.`);

const remove = (discordId, slot) => deleteInstall.run(discordId, slot).changes > 0;

function formatInstall(row) {
  const slot = slotInfo(row.slot);
  const description = CATALOG.find((item) => item.name === row.item_name)?.description;
  const organic = row.cryo == null ? "" : row.cryo ? " · 🧊 organic in Cryo" : " · organic discarded";
  return `${slot?.emoji ?? "🔧"} **${row.item_name}** · ${slot?.label ?? row.slot}${organic}${description ? `\n↳ ${description}` : ""}`;
}

function formatCatalog() {
  return SLOTS.map((slot) => {
    const names = CATALOG.filter((item) => item.slot === slot.key).map((item) => item.name);
    return names.length ? `${slot.emoji} **${slot.label}:** ${names.join(", ")}` : null;
  })
    .filter(Boolean)
    .join("\n");
}

module.exports = {
  SLOTS,
  MAX_INSTALLS,
  maxInstallsFor,
  CATALOG,
  CRYO_FEE_TOKENS,
  slotInfo,
  getItem,
  itemByName,
  priceOf,
  getInstalled,
  getSlot,
  getRoster,
  checkInstall,
  install,
  installProblem,
  remove,
  quoteSwap,
  swap,
  quoteSale,
  sell,
  tradeProblem,
  formatInstall,
  formatCatalog
};
