const { ActionRowBuilder, StringSelectMenuBuilder } = require("discord.js");

// The deadline choices shared by /a Order, /a Quests and bounties.
// [value, label, ms]; 0 ms means no deadline.
const DEADLINES = [
  ["none", "No deadline", 0],
  ["1h", "1 hour", 3600e3],
  ["6h", "6 hours", 6 * 3600e3],
  ["24h", "24 hours", 24 * 3600e3],
  ["3d", "3 days", 3 * 86400e3],
  ["7d", "7 days", 7 * 86400e3]
];

const find = (value) => DEADLINES.find(([v]) => v === value);
const deadlineMs = (value) => find(value)?.[2] ?? 0;
const deadlineLabel = (value) => find(value)?.[1] ?? "No deadline";

// A "Deadline..." select. allowNone: false drops "No deadline" (bounties hold
// escrow, so they always end).
function deadlineSelectRow(customId, { allowNone = true } = {}) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder("Deadline...")
      .addOptions(DEADLINES.filter(([, , ms]) => allowNone || ms > 0).map(([value, label]) => ({ label, value })))
  );
}

// "YYYY-MM-DD HH:MM:SS" UTC, the shape datetime('now') stores; null for 0.
const deadlineAt = (ms, now = Date.now()) => (ms > 0 ? new Date(now + ms).toISOString().slice(0, 19).replace("T", " ") : null);

module.exports = { DEADLINES, deadlineMs, deadlineLabel, deadlineSelectRow, deadlineAt };
