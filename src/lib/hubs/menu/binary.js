const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder } = require("discord.js");
const { encode, decode } = require("../../binary");
const { setState, getState, clearState } = require("../pendingState");

// Same shape as pigpen.js: two buttons, one shared modal, result replaces
// the ephemeral menu message.

const ENCODE_BUTTON_ID = "mn:binary:encode";
const DECODE_BUTTON_ID = "mn:binary:decode";
const MODAL_ID = "mn:binary:modal";

// Room for the ``` fences inside Discord's 2000-char message cap.
const INLINE_LIMIT = 1990;

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(ENCODE_BUTTON_ID).setLabel("Text → Binary").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(DECODE_BUTTON_ID).setLabel("Binary → Text").setStyle(ButtonStyle.Primary)
    )
  ];
}

// Entry point for a main-menu "Binary" click.
async function start(interaction) {
  return interaction.update({ content: "Text to binary, or binary to text?", components: components() });
}

function buildModal(mode) {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle(mode === "encode" ? "Text → Binary" : "Binary → Text")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("text")
          .setLabel(mode === "encode" ? "Text to convert" : "Binary to convert (0s and 1s)")
          .setStyle(TextInputStyle.Paragraph)
          // Each ASCII char becomes 9 output chars, so 400 in stays roughly
          // a message out; binary in can use the modal's full 4000.
          .setMaxLength(mode === "encode" ? 400 : 4000)
          .setRequired(true)
      )
    );
}

// Handles both buttons from components() above.
function handleButton(interaction) {
  const mode = interaction.customId === ENCODE_BUTTON_ID ? "encode" : "decode";
  setState(interaction.message.id, { mode });

  return interaction.showModal(buildModal(mode));
}

async function handleModalSubmit(interaction) {
  const { mode } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!mode) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const input = interaction.fields.getTextInputValue("text");
  const result = mode === "encode" ? encode(input) : decode(input);

  if (result === null) {
    return interaction.update({ content: "That isn't valid binary — it should be only 0s and 1s, in groups of 8.", components: [] });
  }

  // Pure computation, no network I/O ahead of this — a single update is the ack.
  if (result.length + 6 > INLINE_LIMIT) {
    const file = new AttachmentBuilder(Buffer.from(result, "utf8"), { name: mode === "encode" ? "binary.txt" : "text.txt" });
    return interaction.update({ content: "Result was too long for a message, so here it is as a file:", components: [], files: [file] });
  }
  return interaction.update({ content: "```" + result.replace(/```/g, "`​``") + "```", components: [] });
}

module.exports = { ENCODE_BUTTON_ID, DECODE_BUTTON_ID, MODAL_ID, components, start, handleButton, handleModalSubmit };
