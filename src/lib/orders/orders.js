const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const db = require("../../db/db");
const config = require("../../config");
const tokens = require("../tokens");
const { discordTimestamp } = require("../time");
const { getType } = require("./types");
const war = require("../war");

// Order engine: one active order at a time (enforced by a partial unique
// index on orders.status), completion detection fed by the event listeners
// and the per-minute sweep, at-most-once payment, and end-of-order summaries.

const STATUS_WORDS = { ended: "ended", cancelled: "was cancelled", expired: "expired" };
const ORDER_COLOR = 0xc9a227;

function hydrate(row) {
  return row && { ...row, target: JSON.parse(row.target), reward: JSON.parse(row.reward) };
}

function getActiveOrder() {
  return hydrate(db.prepare("SELECT * FROM orders WHERE status = 'active'").get());
}

function getOrder(id) {
  return hydrate(db.prepare("SELECT * FROM orders WHERE id = ?").get(id));
}

function getCompleters(orderId) {
  return db.prepare("SELECT discord_id FROM order_completions WHERE order_id = ? ORDER BY completed_at").all(orderId).map((r) => r.discord_id);
}

// "YYYY-MM-DD HH:MM:SS" UTC, the same shape datetime('now') stores.
function sqliteUtc(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

const isPastDeadline = (order) => order.deadline_at && new Date(order.deadline_at + "Z").getTime() <= Date.now();

// Inserts the order, or returns null if another one is already active.
// front: optional faction colours for the message board while it's active.
function createOrder({ type, target, reward, deadlineMs, createdBy, front = null }) {
  try {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO orders (type, target, reward, deadline_at, created_by, front) VALUES (?, ?, ?, ?, ?, ?)")
      .run(type, JSON.stringify(target), JSON.stringify(reward), deadlineMs ? sqliteUtc(Date.now() + deadlineMs) : null, createdBy, front);
    return getOrder(lastInsertRowid);
  } catch (err) {
    if (err.code === "SQLITE_CONSTRAINT_UNIQUE") return null;
    throw err;
  }
}

function setTarget(orderId, target) {
  db.prepare("UPDATE orders SET target = ? WHERE id = ?").run(JSON.stringify(target), orderId);
}

// For orders that make their own poll/thread: the order row already exists
// (and is active) before the poll/thread does, so every vote or reply counts
// from the first one. Network I/O: call after acking. Returns { order } with
// the real target saved, or { error } with the order quietly cancelled (no
// summary post -- it never went out) so the one-active slot is free again.
async function materializeTarget(client, order) {
  if (!order.target.pending) return { order };
  try {
    const target = await getType(order.type).create(client, order.target.channelId, order.target.create);
    setTarget(order.id, target);
    return { order: getOrder(order.id) };
  } catch (err) {
    db.prepare("UPDATE orders SET status = 'cancelled', ended_at = datetime('now') WHERE id = ? AND status = 'active'").run(order.id);
    return { error: err.message };
  }
}

const CLAIM_PREFIX = "ord:claim:";

// Claimable (manual) orders carry an "I did it" button while they're live.
function announcementComponents(order) {
  if (!getType(order.type)?.claimable) return [];
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(CLAIM_PREFIX + order.id).setLabel("I did it").setEmoji("✅").setStyle(ButtonStyle.Success)
    )
  ];
}

function describeOrder(order) {
  return getType(order.type).describe(order.target);
}

function deadlineText(order) {
  return order.deadline_at ? `${discordTimestamp(order.deadline_at, "f")} (${discordTimestamp(order.deadline_at, "R")})` : "None";
}

function announcementEmbed(order, closedText) {
  const embed = new EmbedBuilder()
    .setColor(closedText ? 0x95a5a6 : ORDER_COLOR)
    .setTitle(`📜 Order #${order.id}${closedText ? ` (${closedText})` : ""}`)
    .setDescription(describeOrder(order))
    .addFields({ name: "Reward", value: tokens.formatAmounts(order.reward) }, { name: "Deadline", value: deadlineText(order) });
  if (!closedText) embed.setFooter({ text: "Rewards are paid automatically, once per member." });
  return embed;
}

// Posts the announcement and records where it went. Network I/O: call after acking.
async function announce(client, order) {
  const channel = await client.channels.fetch(config.channels.orders).catch(() => null);
  const sent = channel ? await channel.send({ embeds: [announcementEmbed(order)], components: announcementComponents(order) }).catch(() => null) : null;
  if (sent) db.prepare("UPDATE orders SET announce_channel_id = ?, announce_message_id = ? WHERE id = ?").run(sent.channelId, sent.id, order.id);
  return sent;
}

// Runs the order type's start hook (e.g. joining a target thread). Network
// I/O: call after acking. Returns a warning string for the admin, or null.
async function startOrder(client, order) {
  const start = getType(order.type)?.start;
  return start ? start(client, order).catch((err) => `Setup failed: ${err.message}`) : null;
}

// Records a completion and pays the reward in one transaction. Returns true
// only the first time a member completes a given order.
const recordCompletion = db.transaction((order, userId) => {
  const inserted = db.prepare("INSERT OR IGNORE INTO order_completions (order_id, discord_id) VALUES (?, ?)").run(order.id, userId).changes === 1;
  if (inserted) tokens.grantMany(userId, order.reward, { reason: "order_reward", actorId: null, ref: String(order.id) });
  if (inserted) war.earnOrder(); // queued with the payment, so a completion counts for the war exactly once
  return inserted;
});

async function complete(client, order, userId) {
  if (order.status !== "active" || isPastDeadline(order)) return false;
  if (!recordCompletion(order, userId)) return false;
  const user = await client.users.fetch(userId).catch(() => null);
  await user?.send(`Order #${order.id} complete: you earned ${tokens.formatAmounts(order.reward)}. Check \`/m\` → Tokens.`).catch(() => {});
  return true;
}

// Event hooks. kind is "message", "reaction" or "pollVote"; args are passed
// to the active order type's matcher, which returns the completing user id.
async function handleEvent(client, kind, ...args) {
  const order = getActiveOrder();
  // A pending target (poll/thread still being created) can't be matched yet;
  // its channelId is the parent channel, not the thread.
  if (!order || order.target.pending) return;
  const match = getType(order.type)?.events?.[kind];
  if (!match) return;
  const userId = match(order, ...args);
  if (userId) await complete(client, order, userId);
}

// Closes the active order and posts the summary. Returns false if it was
// already closed (e.g. two admins pressing End, or End racing the deadline).
async function endOrder(client, orderId, status, actorId) {
  const changed = db
    .prepare("UPDATE orders SET status = ?, ended_at = datetime('now'), ended_by = ? WHERE id = ? AND status = 'active'")
    .run(status, actorId ?? null, orderId).changes;
  if (changed !== 1) return false;

  const order = getOrder(orderId);
  const completers = getCompleters(orderId);
  let list = completers.map((id) => `<@${id}>`).join(", ");
  if (list.length > 1700) list = list.slice(0, list.lastIndexOf(",", 1700)) + ", and more";
  const summary = `**Order #${order.id} ${STATUS_WORDS[status]}.** ${
    completers.length ? `Completed by ${completers.length}: ${list}` : "Nobody completed it."
  }`;

  const channel = await client.channels.fetch(order.announce_channel_id || config.channels.orders).catch(() => null);
  if (channel) {
    await channel.send({ content: summary, allowedMentions: { parse: [] } }).catch(() => {});
    if (order.announce_message_id) {
      const msg = await channel.messages.fetch(order.announce_message_id).catch(() => null);
      await msg?.edit({ embeds: [announcementEmbed(order, status)], components: [] }).catch(() => {});
    }
  }
  return true;
}

// Per-minute: expire overdue orders, and credit a minute to everyone in a
// voice order's channel.
async function runOrderSweep(client) {
  const order = getActiveOrder();
  if (!order) return;
  if (isPastDeadline(order)) return endOrder(client, order.id, "expired", null);

  if (order.target.pending) return;

  const type = getType(order.type);
  if (type.matchingMembers) {
    for (const userId of type.matchingMembers(client, order)) await complete(client, order, userId);
  }
  if (!type.presentMembers) return;
  const credit = db.prepare(
    "INSERT INTO order_voice_progress (order_id, discord_id, minutes) VALUES (?, ?, 1) ON CONFLICT(order_id, discord_id) DO UPDATE SET minutes = minutes + 1 RETURNING minutes"
  );
  for (const userId of type.presentMembers(client, order)) {
    const { minutes } = credit.get(order.id, userId);
    if (minutes >= order.target.minutes) await complete(client, order, userId);
  }
}

module.exports = {
  getActiveOrder,
  getOrder,
  getCompleters,
  createOrder,
  setTarget,
  materializeTarget,
  recordCompletion,
  CLAIM_PREFIX,
  describeOrder,
  deadlineText,
  announcementEmbed,
  announce,
  startOrder,
  complete,
  handleEvent,
  endOrder,
  runOrderSweep
};
