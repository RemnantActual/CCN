const db = require("../db/db");
const config = require("../config");
const { getMemberTier, tierRank } = require("./permissions");

// RP-only cyberware: a record of who has what installed. It has no stats.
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
  "INSERT INTO cyberware_installs (discord_id, slot, item_name) VALUES (?, ?, ?)"
);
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

const install = db.transaction((discordId, item, cap = MAX_INSTALLS) => {
  const reason = checkInstall(discordId, item, cap);
  if (reason) return { ok: false, reason };
  insertInstall.run(discordId, item.slot, item.name);
  return { ok: true };
});

const installProblem = (reason, cap = MAX_INSTALLS) => (reason === "slot" ? "That slot already has chrome in it." : `That's the ${cap}-piece limit.`);

const remove = (discordId, slot) => deleteInstall.run(discordId, slot).changes > 0;

function formatInstall(row) {
  const slot = slotInfo(row.slot);
  const description = CATALOG.find((item) => item.name === row.item_name)?.description;
  return `${slot?.emoji ?? "🔧"} **${row.item_name}** · ${slot?.label ?? row.slot}${description ? `\n↳ ${description}` : ""}`;
}

function formatCatalog() {
  return SLOTS.map((slot) => {
    const names = CATALOG.filter((item) => item.slot === slot.key).map((item) => item.name);
    return names.length ? `${slot.emoji} **${slot.label}:** ${names.join(", ")}` : null;
  })
    .filter(Boolean)
    .join("\n");
}

module.exports = { SLOTS, MAX_INSTALLS, maxInstallsFor, CATALOG, slotInfo, getItem, getInstalled, getRoster, checkInstall, install, installProblem, remove, formatInstall, formatCatalog };
