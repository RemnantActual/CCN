const { ActionRowBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { warningEmbed } = require("../../embeds");
const { setState, getState, clearState } = require("../pendingState");

const USER_SELECT_ID = "ab:warn:user";
const MODAL_ID = "ab:warn:modal";

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Agent to warn..."))];
}

// Captures the User directly, like poke.js — Warn never mutates roles, so
// unlike demote.js it has no reason to fetch a live GuildMember.
function handleUserSelect(interaction) {
  const agent = interaction.users.first();
  setState(interaction.message.id, { agent });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Warn ${agent.tag}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("reason").setLabel("Reason").setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true)
        )
      )
  );
}

async function reportToAdminAlerts(interaction, embed) {
  const alertChannel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  if (alertChannel) await alertChannel.send({ embeds: [embed] }).catch(() => {});
}

async function handleModalSubmit(interaction) {
  const { agent } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }

  const reason = interaction.fields.getTextInputValue("reason").trim();

  // Ack before any network I/O below (the DM, the adminAlerts post) --
  // Discord's 3-second first-response window can't survive real I/O ahead
  // of it on this machine's known intermittent latency (see memory:
  // ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Recording warning...", components: [] });

  db.prepare("INSERT INTO warnings (agent_discord_id, issued_by_id, reason) VALUES (?, ?, ?)").run(agent.id, interaction.user.id, reason);
  const count = db.prepare("SELECT COUNT(*) c FROM warnings WHERE agent_discord_id = ?").get(agent.id).c;

  // Plain text, not an embed -- every other DM this bot sends (Demote,
  // Poke, Meetup) is plain content; an embed here would be a one-off tone
  // inconsistency. The embed only goes to adminAlerts, below.
  const delivered = await agent
    .send(`You've received a warning from CLASSIFIED CCN.\nReason: ${reason}\n\nThis is warning #${count} for you.`)
    .then(() => true, () => false);

  console.log(`Warn issued by ${interaction.user.tag} to ${agent.tag} (warning #${count}): ${reason}`);
  await interaction.editReply({
    content: `${agent.tag} warned (warning #${count}).${delivered ? "" : " Could not DM them — their DMs may be closed."}`
  });
  await reportToAdminAlerts(interaction, warningEmbed(agent, interaction.user, reason, count));
}

module.exports = { USER_SELECT_ID, MODAL_ID, components, handleUserSelect, handleModalSubmit };
