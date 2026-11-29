const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const { curseToFit } = require("../../cursedText");
const { setState, getState, clearState } = require("../pendingState");

// Same shape as pigpen.js/binary.js: pick an intensity, type the text in a
// modal, result replaces the ephemeral menu message as plain text (not a
// code block) so it can be copied straight out and pasted anywhere.

const LEVEL_PREFIX = "mn:cursed:level:";
const MODAL_ID = "mn:cursed:modal";

// Discord's 2000-char cap; curseToFit backs off the intensity to stay under it.
const MAX_OUTPUT = 2000;

const LEVEL_BUTTONS = [
  ["mild", "Mild", ButtonStyle.Secondary],
  ["cursed", "Cursed", ButtonStyle.Primary],
  ["unhinged", "Unhinged", ButtonStyle.Danger]
];

function components() {
  return [
    new ActionRowBuilder().addComponents(
      LEVEL_BUTTONS.map(([level, label, style]) => new ButtonBuilder().setCustomId(LEVEL_PREFIX + level).setLabel(label).setStyle(style))
    )
  ];
}

// Entry point for a main-menu "Cursed Text" click.
async function start(interaction) {
  return interaction.update({ content: "How cursed?", components: components() });
}

function handleLevelButton(interaction) {
  const level = interaction.customId.slice(LEVEL_PREFIX.length);
  setState(interaction.message.id, { level });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle("Cursed Text")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("text")
            .setLabel("Text to curse")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(300)
            .setRequired(true)
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { level } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!level) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const text = interaction.fields.getTextInputValue("text");
  // Pure computation, no network I/O ahead of this — a single update is the ack.
  return interaction.update({ content: curseToFit(text, level, MAX_OUTPUT), components: [] });
}

module.exports = { LEVEL_PREFIX, MODAL_ID, components, start, handleLevelButton, handleModalSubmit };
