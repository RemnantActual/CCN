const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const { encode, decode } = require("../../pigpen");
const { setState, getState, clearState } = require("../pendingState");

const ENCRYPT_BUTTON_ID = "mn:pigpen:encrypt";
const DECRYPT_BUTTON_ID = "mn:pigpen:decrypt";
const MODAL_ID = "mn:pigpen:modal";

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(ENCRYPT_BUTTON_ID).setLabel("Encrypt").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(DECRYPT_BUTTON_ID).setLabel("Decrypt").setStyle(ButtonStyle.Primary)
    )
  ];
}

// Entry point for a main-menu "Pigpen" click.
async function start(interaction) {
  return interaction.update({ content: "Encrypt or decrypt?", components: components() });
}

function buildModal(mode) {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle(mode === "encrypt" ? "Encrypt" : "Decrypt")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("text")
          .setLabel(mode === "encrypt" ? "Text to encrypt" : "Glyphs to decrypt")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(400)
          .setRequired(true)
      )
    );
}

// Handles both the Encrypt and Decrypt buttons from components() above.
function handleButton(interaction) {
  const mode = interaction.customId === ENCRYPT_BUTTON_ID ? "encrypt" : "decrypt";
  setState(interaction.message.id, { mode });

  return interaction.showModal(buildModal(mode));
}

async function handleModalSubmit(interaction) {
  const { mode } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!mode) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const text = interaction.fields.getTextInputValue("text").trim();
  const result = mode === "encrypt" ? encode(text) : decode(text);

  // Pure computation, no Discord network I/O involved — a single update is
  // enough (see memory: ccn-bot-ack-before-network-io — that concern only
  // applies when real network I/O happens ahead of the first response).
  return interaction.update({ content: "```" + result + "```", components: [] });
}

module.exports = { ENCRYPT_BUTTON_ID, DECRYPT_BUTTON_ID, MODAL_ID, components, start, handleButton, handleModalSubmit };
