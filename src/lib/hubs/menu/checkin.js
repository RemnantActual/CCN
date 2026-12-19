const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { checkinEmbed } = require("../../embeds");
const { rewardCheckin } = require("../../tokens");
const { discordTimestampFromUnix } = require("../../time");
const orders = require("../../orders/orders");
const war = require("../../war");

// Global, not scoped to a hub's launcher message — this modal is reused
// as-is from both /m's Checkin button and the "Check in now" button on a
// poke DM, and it needs no state bridged in (everything it needs comes from
// the modal fields plus interaction.user), so both callers can route
// straight to handleModalSubmit without going through pendingState.
const MODAL_ID = "checkin:modal";

function buildModal() {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle("Check-in")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("mentally")
          .setLabel("Mentally?")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(200)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("spiritually")
          .setLabel("Spiritually?")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(200)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("physically")
          .setLabel("Physically?")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(200)
          .setRequired(false)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("notes")
          .setLabel("Anything else? (all fields optional)")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(false)
      )
    );
}

// Triggered by a button click (either /m's Checkin button or a poke DM's
// "Check in now" button) — just opens the modal above. Leaving every field
// blank and submitting is a complete, valid, blank checkin: skipping is the
// same action as answering, not a separate path.
function handleButton(interaction) {
  return interaction.showModal(buildModal());
}

async function handleModalSubmit(interaction) {
  const mentally = interaction.fields.getTextInputValue("mentally").trim() || null;
  const spiritually = interaction.fields.getTextInputValue("spiritually").trim() || null;
  const physically = interaction.fields.getTextInputValue("physically").trim() || null;
  const notes = interaction.fields.getTextInputValue("notes").trim() || null;

  db.prepare(`
    INSERT INTO users (discord_id, last_checkin_at, updated_at)
    VALUES (?, datetime('now'), datetime('now'))
    ON CONFLICT(discord_id) DO UPDATE SET last_checkin_at = datetime('now'), updated_at = datetime('now')
  `).run(interaction.user.id);

  db.prepare(`
    INSERT INTO checkins (discord_id, mentally, spiritually, physically, notes)
    VALUES (?, ?, ?, ?, ?)
  `).run(interaction.user.id, mentally, spiritually, physically, notes);

  // Ack before the adminAlerts post below -- Discord's 3-second first-response
  // window can't survive real network I/O ahead of it on this machine's known
  // intermittent latency, and the agent's confirmation doesn't depend on the
  // alert-channel post succeeding anyway. This modal is always shown from a
  // button click (either /m's launcher or a poke DM), so the submit
  // interaction always has `.message` and `.update()` available — edits that
  // same message in place, clearing its buttons, whether that's the ephemeral
  // /m message or the poke DM itself.
  // One random Tier I token per check-in window (sync DB, before the ack).
  const reward = rewardCheckin(interaction.user.id);
  // The war counts a check-in once per window too: the same one that pays the token.
  if (reward.token) war.earnCheckin();
  const rewardLine = reward.token
    ? `\n+1 ${reward.emoji} ${reward.label} token.`
    : `\nNext check-in token ${discordTimestampFromUnix(Math.floor(reward.nextAt / 1000), "R")}.`;
  await interaction.update({ content: `Check-in recorded. Stay safe out there.${rewardLine}`, components: [] });

  // A live "Check in" order. After the ack (it DMs on payout); fire-and-forget
  // so the adminAlerts post below isn't held up.
  orders.handleEvent(interaction.client, "checkin", interaction.user.id).catch((err) => console.error("Order check-in hook error:", err));
  require("../../quests/auto").handleQuestEvent(interaction.client, "checkin", interaction.user.id).catch((err) => console.error("Quest check-in hook error:", err));

  // Submitted check-ins have their own channel; missed-check-in alerts stay in adminAlerts.
  const alertChannel = await interaction.client.channels.fetch(config.channels.checkins || config.channels.adminAlerts).catch(() => null);
  if (alertChannel) {
    await alertChannel.send({ embeds: [checkinEmbed(interaction.user, { mentally, spiritually, physically, notes })] }).catch(() => {});
  }
}

module.exports = { MODAL_ID, buildModal, handleButton, handleModalSubmit };
