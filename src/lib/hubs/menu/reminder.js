const { ActionRowBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const db = require("../../../db/db");
const { discordTimestamp } = require("../../time");
const { setState, getState, clearState } = require("../pendingState");

const DURATION_SELECT_ID = "mn:reminder:duration";
const MODAL_ID = "mn:reminder:modal";

// Duplicated from task.js's REMINDER_OPTIONS rather than shared/imported --
// matches this codebase's established small-duplication idiom (see e.g.
// reportToAdminAlerts, copy-pasted per file rather than centralized) and
// keeps this file independent of menu/task.js. A personal reminder, distinct
// from Task's shared-thread one.
const REMINDER_OPTIONS = [
  { label: "15 minutes", minutes: 15 },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "2 hours", minutes: 120 },
  { label: "4 hours", minutes: 240 },
  { label: "8 hours", minutes: 480 },
  { label: "12 hours", minutes: 720 },
  { label: "1 day", minutes: 1440 },
  { label: "3 days", minutes: 4320 },
  { label: "7 days", minutes: 10080 }
];

function durationComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(DURATION_SELECT_ID)
        .setPlaceholder("Remind me in...")
        .addOptions(REMINDER_OPTIONS.map((opt) => ({ label: opt.label, value: String(opt.minutes) })))
    )
  ];
}

async function start(interaction) {
  return interaction.update({ content: "Remind you in...", components: durationComponents() });
}

function handleDurationSelect(interaction) {
  const minutes = parseInt(interaction.values[0], 10);
  setState(interaction.message.id, { minutes });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle("Reminder")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("note")
            .setLabel("What do you want to be reminded about?")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(500)
            .setRequired(false)
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { minutes } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!minutes) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const note = interaction.fields.getTextInputValue("note").trim() || null;

  // No Discord network call happens anywhere in this handler (delivery is
  // deferred to the cron sweep in scheduler.js, not a DM sent here) — still
  // ack first as a matter of consistency/discipline with every other handler.
  await interaction.update({ content: "Reminder set.", components: [] });

  const info = db
    .prepare(`INSERT INTO personal_reminders (discord_id, note, remind_at) VALUES (?, ?, datetime('now', '+' || ? || ' minutes'))`)
    .run(interaction.user.id, note, minutes);
  const row = db.prepare("SELECT * FROM personal_reminders WHERE id = ?").get(info.lastInsertRowid);

  await interaction.editReply({
    content: `⏰ I'll DM you ${discordTimestamp(row.remind_at)} (${discordTimestamp(row.remind_at, "f")}).`
  });
}

module.exports = { DURATION_SELECT_ID, MODAL_ID, durationComponents, start, handleDurationSelect, handleModalSubmit };
