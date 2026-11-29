const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { effectiveIntervalHours } = require("../../checkins");
const { setState, getState, clearState } = require("../pendingState");

const MODAL_ID = "ab:interval:modal";

// Opened from /a Checkins' "Set interval" button, once an agent is picked there.
function showModalFor(interaction, agent) {
  setState(interaction.message.id, { agent });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Check-in interval: ${agent.tag}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("hours")
            .setLabel("Hours")
            .setPlaceholder("Blank = view current, 'clear' = reset to default")
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { agent } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }

  const raw = interaction.fields.getTextInputValue("hours").trim();

  if (raw === "") {
    const userRow = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(agent.id);
    const current = effectiveIntervalHours(userRow);
    const isCustom = userRow?.checkin_interval_hours !== null && userRow?.checkin_interval_hours !== undefined;
    return interaction.update({
      content: `${agent.tag}'s check-in window is **${current}h**${
        isCustom ? " (custom)" : ` (server default — ${config.ccn.checkInIntervalHours}h)`
      }.`,
      components: []
    });
  }

  if (raw.toLowerCase() === "clear") {
    db.prepare(`
      INSERT INTO users (discord_id, checkin_interval_hours, updated_at)
      VALUES (?, NULL, datetime('now'))
      ON CONFLICT(discord_id) DO UPDATE SET checkin_interval_hours = NULL, updated_at = datetime('now')
    `).run(agent.id);
    return interaction.update({
      content: `Cleared ${agent.tag}'s custom interval — back to the server default (${config.ccn.checkInIntervalHours}h).`,
      components: []
    });
  }

  const hours = parseInt(raw, 10);
  if (!Number.isInteger(hours) || hours < 1 || hours > 8760) {
    return interaction.update({ content: "Hours must be a whole number from 1 to 8760, blank, or `clear`.", components: [] });
  }

  db.prepare(`
    INSERT INTO users (discord_id, checkin_interval_hours, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(discord_id) DO UPDATE SET checkin_interval_hours = ?, updated_at = datetime('now')
  `).run(agent.id, hours, hours);

  return interaction.update({ content: `${agent.tag}'s check-in window is now **${hours}h**.`, components: [] });
}

module.exports = { MODAL_ID, showModalFor, handleModalSubmit };
