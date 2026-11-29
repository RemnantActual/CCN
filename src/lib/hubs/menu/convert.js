const { ActionRowBuilder, StringSelectMenuBuilder, AttachmentBuilder } = require("discord.js");
const { OUTPUT_FORMAT_NAMES, convertAttachment, cleanup } = require("../../convert");
const { getState, clearState } = require("../pendingState");

const FORMAT_SELECT_ID = "mn:convert:format";

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(FORMAT_SELECT_ID)
        .setPlaceholder("Target format...")
        .addOptions(OUTPUT_FORMAT_NAMES.map((name) => ({ label: name, value: name })))
    )
  ];
}

function noFileMessage() {
  return { content: "No file attached. Re-run `/m` with the `file` option set, then pick Convert again.", components: [] };
}

// Original /convert posted the result publicly (not ephemeral) — same reason
// as menu/random.js for why this is a followUp, not an edit to the launcher.
async function handleFormatSelect(interaction) {
  const { file } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!file) return interaction.update(noFileMessage());

  const to = interaction.values[0];
  await interaction.update({ content: `Converting \`${file.name}\` to \`${to}\`...`, components: [] });

  let outputPath;
  try {
    outputPath = await convertAttachment(file, to);
    const attachment = new AttachmentBuilder(outputPath, { name: `converted.${to}` });
    await interaction.followUp({ content: `Converted \`${file.name}\` → \`converted.${to}\`.`, files: [attachment] });
    await interaction.editReply({ content: "Posted." });
  } catch (err) {
    await interaction.editReply({ content: `Conversion failed: ${err.message}` });
  } finally {
    if (outputPath) await cleanup(outputPath);
  }
}

module.exports = { FORMAT_SELECT_ID, components, noFileMessage, handleFormatSelect };
