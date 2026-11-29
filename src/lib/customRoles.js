const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder } = require("discord.js");
const db = require("../db/db");
const config = require("../config");

// Personal custom roles, bought from the /m Tokens shop (a reward whose
// grants is { customRole: true }). Any number per member (each one costs more
// than the last, see priceFor), hoisted, always kept in the
// band between the "Custom Roles" divider (above) and the "Special Roles"
// divider (below). Every Discord call here happens after the caller has acked
// the interaction (see the ack-before-network-I/O rule); validate() and the
// DB helpers are synchronous so they can run before the ack.

const SETTINGS = config.customRoles ?? {};
const EDIT_COST = SETTINGS.editCost ?? { spectrum: 1 };

// Discord allows 25 options in a select; 24 leaves headroom.
const SWATCHES = [
  ["Crimson", "DC143C", "🟥"],
  ["Red", "FF3B30", "🟥"],
  ["Rose", "FF6F91", "🟥"],
  ["Hot Pink", "FF2D95", "🟪"],
  ["Coral", "FF7F50", "🟧"],
  ["Orange", "FF8C00", "🟧"],
  ["Amber", "FFB300", "🟧"],
  ["Gold", "C9A227", "🟨"],
  ["Yellow", "FFE135", "🟨"],
  ["Lime", "A4E400", "🟩"],
  ["Green", "2ECC71", "🟩"],
  ["Emerald", "00A86B", "🟩"],
  ["Teal", "00A3A3", "🟦"],
  ["Cyan", "00E5FF", "🟦"],
  ["Sky", "5DADEC", "🟦"],
  ["Blue", "2F6FED", "🟦"],
  ["Navy", "1F3A93", "🟦"],
  ["Indigo", "5B3FD6", "🟪"],
  ["Purple", "9B59B6", "🟪"],
  ["Lavender", "C3A6FF", "🟪"],
  ["Brown", "8B5A2B", "🟫"],
  ["Silver", "C0C7CF", "⬜"],
  ["White", "FFFFFF", "⬜"],
  ["Shadow", "2B2D31", "⬛"]
].map(([name, hex, emoji]) => ({ name, hex, emoji, color: parseInt(hex, 16) }));

const NAME_ID = "cr_name";
const SWATCH_ID = "cr_swatch";
const HEX_ID = "cr_hex";

// ---- DB ----

// A member's finished roles, oldest first.
const listOwned = (discordId) => db.prepare("SELECT * FROM custom_roles WHERE discord_id = ? AND role_id IS NOT NULL ORDER BY id").all(discordId);
const getRow = (rowId) => db.prepare("SELECT * FROM custom_roles WHERE id = ?").get(rowId) ?? null;

// Every row the member has, including ones still being created -- what the
// next role's price is based on, so an in-flight buy already counts.
const countAll = (discordId) => db.prepare("SELECT COUNT(*) AS n FROM custom_roles WHERE discord_id = ?").get(discordId).n;

// Each role already owned adds +1 to every token in the base cost: 3, 4, 5...
function priceFor(discordId, baseCost) {
  const owned = countAll(discordId);
  return Object.fromEntries(Object.entries(baseCost).map(([token, n]) => [token, n + owned]));
}

// Pending row (role_id NULL) for a buy in flight -> its row id.
const reserve = (discordId) => Number(db.prepare("INSERT INTO custom_roles (discord_id) VALUES (?)").run(discordId).lastInsertRowid);
const setRoleId = (rowId, roleId) => db.prepare("UPDATE custom_roles SET role_id = ? WHERE id = ?").run(roleId, rowId);
const release = (rowId) => db.prepare("DELETE FROM custom_roles WHERE id = ?").run(rowId);
const markEdited = (rowId) => db.prepare("UPDATE custom_roles SET last_edited_at = datetime('now') WHERE id = ?").run(rowId);

// ---- Validation (synchronous, cache only) ----

const hexOf = (color) => "#" + (color ?? 0).toString(16).padStart(6, "0").toUpperCase();

function parseHex(raw) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw.trim());
  if (!m) return null;
  const digits = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return parseInt(digits, 16);
}

// The dividers, from cache. Null if either is missing or unset.
function band(guild) {
  const divider = SETTINGS.dividerRoleId && guild?.roles.cache.get(SETTINGS.dividerRoleId);
  const floor = SETTINGS.floorRoleId && guild?.roles.cache.get(SETTINGS.floorRoleId);
  return divider && floor ? { divider, floor } : null;
}

// -> { name, color } or { error }. ownRoleId lets an edit keep its own name.
function validate(guild, rawName, swatchValue, rawHex, ownRoleId = null) {
  const name = (rawName ?? "").trim().replace(/\s+/g, " ");
  if (!name) return { error: "Give your role a name." };
  if (name.length > 100) return { error: "Role names can be at most 100 characters." };
  if (/@(everyone|here)/i.test(name)) return { error: "Role names can't contain @everyone or @here." };
  const clash = guild?.roles.cache.find((r) => r.id !== ownRoleId && r.name.trim().toLowerCase() === name.toLowerCase());
  if (clash) return { error: `There's already a role called **${clash.name}** — pick a different name.` };

  let color = null;
  if (rawHex && rawHex.trim()) {
    color = parseHex(rawHex);
    if (color === null) return { error: `I couldn't read \`${rawHex.trim()}\` as a hex color. Use something like \`#c9a227\`, or leave it blank and pick from the dropdown.` };
  } else if (swatchValue) {
    color = SWATCHES.find((s) => s.hex === swatchValue)?.color ?? null;
  }
  if (color === null) return { error: "Pick a color from the dropdown or type a hex code." };
  if (color === 0) color = 0x010101; // Discord treats 0 as "no color"
  return { name, color };
}

// Reads the three fields off a submitted modal.
function readModal(interaction) {
  const f = interaction.fields;
  const swatch = (() => {
    try {
      return f.getStringSelectValues(SWATCH_ID)[0] ?? null;
    } catch {
      return null;
    }
  })();
  const hex = (() => {
    try {
      return f.getTextInputValue(HEX_ID);
    } catch {
      return "";
    }
  })();
  return { name: f.getTextInputValue(NAME_ID), swatch, hex };
}

// ---- Modal ----

function closestSwatch(color) {
  if (color == null) return null;
  const rgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  const [r, g, b] = rgb(color);
  let best = null;
  let bestDist = Infinity;
  for (const s of SWATCHES) {
    const [sr, sg, sb] = rgb(s.color);
    const d = (r - sr) ** 2 + (g - sg) ** 2 + (b - sb) ** 2;
    if (d < bestDist) [best, bestDist] = [s, d];
  }
  return best;
}

// prefill: { name, color } for an edit. An exact non-swatch color goes into the hex box.
function modal(customId, title, prefill = null) {
  const nameInput = new TextInputBuilder().setCustomId(NAME_ID).setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true);
  if (prefill?.name) nameInput.setValue(prefill.name);

  const exact = prefill ? SWATCHES.find((s) => s.color === prefill.color) : null;
  const preselect = exact ?? (prefill ? closestSwatch(prefill.color) : null);
  const select = new StringSelectMenuBuilder()
    .setCustomId(SWATCH_ID)
    .setPlaceholder("Pick a color")
    .setRequired(false)
    .setMaxValues(1)
    .addOptions(
      SWATCHES.map((s) => ({ label: s.name, value: s.hex, description: `#${s.hex}`, emoji: { name: s.emoji }, default: preselect?.hex === s.hex }))
    );

  const hexInput = new TextInputBuilder().setCustomId(HEX_ID).setStyle(TextInputStyle.Short).setMaxLength(7).setMinLength(0).setRequired(false).setPlaceholder("#c9a227 — overrides the dropdown");
  if (prefill && !exact) hexInput.setValue(hexOf(prefill.color));

  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title)
    .addLabelComponents(
      new LabelBuilder().setLabel("Role name").setTextInputComponent(nameInput),
      new LabelBuilder().setLabel("Color").setDescription("Pick a swatch, or type an exact hex below.").setStringSelectMenuComponent(select),
      new LabelBuilder()
        .setLabel("Custom hex (optional)")
        .setDescription("Want an exact shade? Grab a hex code from htmlcolorcodes.com/color-picker")
        .setTextInputComponent(hexInput)
    );
}

// ---- Discord side (call only after acking) ----

// Moves the role directly under the Custom Roles divider, then re-fetches
// and confirms it really sits between the two dividers.
async function placeInBand(guild, role) {
  await guild.roles.fetch(); // positions in cache can be stale
  const b = band(guild);
  if (!b) throw new Error("the Custom Roles / Special Roles dividers weren't found");
  const inBand = () => role.position < b.divider.position && role.position > b.floor.position;
  if (!inBand()) {
    const target = role.position > b.divider.position ? b.divider.position : b.divider.position - 1;
    await role.setPosition(target, { reason: "Custom role: keep it under the Custom Roles divider" });
    await guild.roles.fetch();
  }
  if (!inBand()) throw new Error("the role couldn't be placed between the Custom Roles and Special Roles dividers");
  return b;
}

async function create(guild, member, { name, color }) {
  const role = await guild.roles.create({
    name,
    colors: { primaryColor: color },
    hoist: true,
    mentionable: false,
    permissions: [],
    reason: `Custom role bought by ${member.user.tag} (${member.id})`
  });
  try {
    const { divider } = await placeInBand(guild, role);
    const toAdd = [role.id];
    if (!member.roles.cache.has(divider.id)) toAdd.push(divider.id);
    await member.roles.add(toAdd, "Custom role purchase");
    return role;
  } catch (err) {
    await role.delete("Custom role setup failed; cleaning up").catch(() => {});
    throw err;
  }
}

// -> { role, recreated }
async function edit(guild, member, row, { name, color }) {
  const existing = row.role_id ? await guild.roles.fetch(row.role_id).catch(() => null) : null;
  if (!existing) {
    const role = await create(guild, member, { name, color });
    return { role, recreated: true };
  }
  await existing.edit({ name, colors: { primaryColor: color }, hoist: true, reason: `Custom role edited by ${member.user.tag}` });
  await placeInBand(guild, existing);
  if (!member.roles.cache.has(existing.id)) await member.roles.add(existing.id, "Custom role edit: re-adding");
  return { role: existing, recreated: false };
}

module.exports = {
  EDIT_COST,
  SWATCHES,
  listOwned,
  getRow,
  priceFor,
  reserve,
  setRoleId,
  release,
  markEdited,
  band,
  validate,
  readModal,
  modal,
  hexOf,
  create,
  edit
};
