const { ContextMenuCommandBuilder, ApplicationCommandType, MessageFlags } = require("discord.js");
const { extractFromMessage, replyWithLoot } = require("../lib/steal");

// Right-click a message -> Apps -> Steal Emojis/Stickers/GIFs. Pulls every
// custom emoji (text and reactions), sticker and GIF out of that message and
// hands them all back as downloadable files in one ephemeral reply -- no tier
// gate, matches every other plain utility command in this bot.
module.exports = {
  global: true,
  data: new ContextMenuCommandBuilder().setName("Steal Emojis/Stickers/GIFs").setType(ApplicationCommandType.Message),

  async execute(interaction) {
    // Ack before discord.js downloads the attachments -- see memory:
    // ccn-bot-ack-before-network-io.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const items = extractFromMessage(interaction.targetMessage);
    await replyWithLoot(interaction, items, "No custom emoji, stickers or GIFs found in that message.");
  }
};
