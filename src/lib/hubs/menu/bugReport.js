const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const config = require("../../../config");
const { bugReportEmbed } = require("../../embeds");

const MODAL_ID = "mn:bugreport:modal";

function buildModal() {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle("Report a Bug/Issue")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("summary").setLabel("Summary").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("details")
          .setLabel("Details (optional)")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(false)
      )
    );
}

// No select step -- goes straight from the button click to the modal, same
// shape as menu/checkin.js's own handleButton.
function handleButton(interaction) {
  return interaction.showModal(buildModal());
}

async function handleModalSubmit(interaction) {
  const summary = interaction.fields.getTextInputValue("summary").trim();
  const details = interaction.fields.getTextInputValue("details").trim() || null;

  // Ack before the adminAlerts post below -- Discord's 3-second first-response
  // window can't survive real network I/O ahead of it on this machine's known
  // intermittent latency (see memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Thanks — reported to the admins.", components: [] });

  const alertChannel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  if (alertChannel) {
    await alertChannel.send({ embeds: [bugReportEmbed(interaction.user, summary, details)] }).catch(() => {});
  }
  console.log(`Bug report from ${interaction.user.tag}: ${summary}`);
}

module.exports = { MODAL_ID, handleButton, handleModalSubmit };
