const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require("discord.js");
const db = require("../../db/db");
const config = require("../../config");
const tokens = require("../tokens");
const orders = require("./orders");
const { getType } = require("./types");
const { isTrustedFewPlus } = require("../permissions");

// Manual-order claims. A member presses "I did it" on the announcement
// (ord:claim:<orderId>), optionally adds a note, and the claim lands in
// adminAlerts with Approve/Deny (ord:approve|deny:<orderId>:<userId>). These
// ids are long-lived: they carry everything they need and survive restarts.
//
// Approval pays through orders.recordCompletion, the same once-per-member
// ledger path as every other order. A claim made while the order was live can
// still be approved after it closes, so a slow review never costs anyone.

const CLAIM_PREFIX = orders.CLAIM_PREFIX;
const MODAL_PREFIX = "ord:claimmodal:";
const APPROVE_PREFIX = "ord:approve:";
const DENY_PREFIX = "ord:deny:";

const isPastDeadline = (order) => order.deadline_at && new Date(order.deadline_at + "Z").getTime() <= Date.now();
const alreadyPaid = (orderId, userId) => !!db.prepare("SELECT 1 FROM order_completions WHERE order_id = ? AND discord_id = ?").get(orderId, userId);

// Sync: why this member can't claim right now, or null.
function claimProblem(order, userId) {
  if (!order || !getType(order.type)?.claimable) return "That order isn't one you can claim.";
  if (order.status !== "active" || isPastDeadline(order)) return "That order is over, so it can't be claimed any more.";
  if (alreadyPaid(order.id, userId)) return "You've already been paid for this order.";
  const claim = db.prepare("SELECT status FROM order_claims WHERE order_id = ? AND discord_id = ?").get(order.id, userId);
  if (claim?.status === "pending") return "Your claim is already waiting for an admin.";
  return null;
}

// Records a pending claim. Returns { ok: true } or { error }.
function openClaim(orderId, userId, note) {
  const problem = claimProblem(orders.getOrder(orderId), userId);
  if (problem) return { error: problem };
  const changed = db
    .prepare(
      `INSERT INTO order_claims (order_id, discord_id, note) VALUES (?, ?, ?)
       ON CONFLICT(order_id, discord_id) DO UPDATE SET
         note = excluded.note, status = 'pending', reviewed_by = NULL, alert_message_id = NULL, created_at = datetime('now')
       WHERE order_claims.status = 'denied'`
    )
    .run(orderId, userId, note || null).changes;
  return changed === 1 ? { ok: true } : { error: "Your claim is already waiting for an admin." };
}

// Approves or denies a pending claim, atomically. Returns null if it was
// already reviewed, else { status, paid, order }.
const reviewClaim = db.transaction((orderId, userId, approve, adminId) => {
  const status = approve ? "approved" : "denied";
  const changed = db
    .prepare("UPDATE order_claims SET status = ?, reviewed_by = ? WHERE order_id = ? AND discord_id = ? AND status = 'pending'")
    .run(status, adminId, orderId, userId).changes;
  if (changed !== 1) return null;
  const order = orders.getOrder(orderId);
  const paid = approve ? orders.recordCompletion(order, userId) : false;
  return { status, paid, order };
});

function claimModal(orderId) {
  return new ModalBuilder()
    .setCustomId(MODAL_PREFIX + orderId)
    .setTitle(`Claim order #${orderId}`)
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("note")
          .setLabel("Proof or a note (optional)")
          .setPlaceholder("e.g. a link to a photo, or a few words on how it went")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(500)
          .setRequired(false)
      )
    );
}

async function handleButton(interaction) {
  const id = interaction.customId;

  if (id.startsWith(CLAIM_PREFIX)) {
    const orderId = Number(id.slice(CLAIM_PREFIX.length));
    const problem = claimProblem(orders.getOrder(orderId), interaction.user.id);
    if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
    // The modal must be the first response, so nothing networked before it.
    return interaction.showModal(claimModal(orderId));
  }

  const approve = id.startsWith(APPROVE_PREFIX);
  if (!approve && !id.startsWith(DENY_PREFIX)) return;
  const [orderId, userId] = id.slice((approve ? APPROVE_PREFIX : DENY_PREFIX).length).split(":");
  if (!isTrustedFewPlus(interaction.member)) {
    return interaction.reply({ content: "Only Trusted Few+ can review claims.", flags: MessageFlags.Ephemeral });
  }

  const result = reviewClaim(Number(orderId), userId, approve, interaction.user.id);
  if (!result) {
    return interaction.update({ content: `${interaction.message.content}\n\n_Already reviewed._`, components: [], allowedMentions: { parse: [] } });
  }
  await interaction.update({
    content: `${interaction.message.content}\n\n${approve ? "✅ Approved" : "❌ Denied"} by <@${interaction.user.id}>.`,
    components: [],
    allowedMentions: { parse: [] }
  });

  const member = await interaction.client.users.fetch(userId).catch(() => null);
  const dm = approve
    ? result.paid
      ? `Your claim for order #${orderId} was approved: you earned ${tokens.formatAmounts(result.order.reward)}. Check \`/m\` → Tokens.`
      : `Your claim for order #${orderId} was approved (you'd already been paid for it).`
    : `Your claim for order #${orderId} was denied. You can claim again while the order is live.`;
  await member?.send(dm).catch(() => {});
}

async function handleModalSubmit(interaction) {
  const orderId = Number(interaction.customId.slice(MODAL_PREFIX.length));
  const note = interaction.fields.getTextInputValue("note").trim();
  const result = openClaim(orderId, interaction.user.id, note);
  if (result.error) return interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
  await interaction.reply({ content: "Claim sent. An admin will check it, and you'll get a DM either way.", flags: MessageFlags.Ephemeral });

  const order = orders.getOrder(orderId);
  const task = order.target.task.length > 300 ? order.target.task.slice(0, 300) + "..." : order.target.task;
  const channel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  const sent = await channel
    ?.send({
      content: `📝 **Order #${orderId} claim** from <@${interaction.user.id}>\n**Task:** ${task}\n**Note:** ${note || "_none_"}`,
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`${APPROVE_PREFIX}${orderId}:${interaction.user.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`${DENY_PREFIX}${orderId}:${interaction.user.id}`).setLabel("Deny").setStyle(ButtonStyle.Danger)
        )
      ],
      allowedMentions: { parse: [] }
    })
    .catch(() => null);
  if (sent) db.prepare("UPDATE order_claims SET alert_message_id = ? WHERE order_id = ? AND discord_id = ?").run(sent.id, orderId, interaction.user.id);
  else console.error(`Order claims: couldn't post claim for order #${orderId} to adminAlerts.`);
}

module.exports = { claimProblem, openClaim, reviewClaim, handleButton, handleModalSubmit };
