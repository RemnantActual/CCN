const { AttachmentBuilder } = require("discord.js");
const { randomEntry } = require("../../phrases");

// Original /random posted publicly (not ephemeral). The hub launcher message
// itself has to stay ephemeral for its buttons to work, so once an ephemeral
// message that can't become public again, so this result goes out as a
// separate public followUp instead of an edit to the launcher.
async function handle(interaction) {
  const entry = randomEntry();

  await interaction.update({ content: "...", components: [] });

  if (entry.type === "image") {
    await interaction.followUp({ files: [new AttachmentBuilder(entry.path, { name: entry.name })] });
  } else {
    await interaction.followUp({ content: entry.content });
  }

  await interaction.editReply({ content: "Posted." });
}

module.exports = { handle };
