const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require("discord.js");
const { extractFromMessage, replyWithLoot } = require("../lib/steal");

const MESSAGE_LINK_PATTERN = /channels\/(?:\d+|@me)\/(\d+)\/(\d+)/;

// Slash-command fallback for the "Steal Emojis/Stickers/GIFs" context-menu
// command (see src/commands/stealMessage.js) -- same extraction, run against
// pasted emoji and/or a message link. Stickers and GIFs can't be pasted as
// text, so the link is the only way to reach them from here.
module.exports = {
  global: true,
  data: new SlashCommandBuilder()
    .setName("steal-emoji")
    .setDescription("Get downloadable files for custom emoji, stickers and GIFs")
    .addStringOption((opt) => opt.setName("emoji").setDescription("Paste one or more custom emoji"))
    .addStringOption((opt) => opt.setName("message_link").setDescription("Link to a message to steal emoji, stickers and GIFs from")),

  async execute(interaction) {
    const pasted = interaction.options.getString("emoji");
    const link = interaction.options.getString("message_link");

    if (!pasted && !link) {
      return interaction.reply({ content: "Give me some emoji to paste, a message link, or both.", flags: MessageFlags.Ephemeral });
    }

    // Ack before the message fetch / attachment downloads below -- see
    // memory: ccn-bot-ack-before-network-io.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const items = pasted ? extractFromMessage({ content: pasted }) : [];

    if (link) {
      const match = link.match(MESSAGE_LINK_PATTERN);
      if (!match) return interaction.editReply({ content: "That doesn't look like a Discord message link." });

      const [, channelId, messageId] = match;
      const channel = await interaction.client.channels.fetch(channelId).catch(() => null);

      // The bot can see channels the invoker can't (admin alerts, Council
      // threads) -- never let a link reach past the invoker's own access.
      const member = channel?.guild ? await channel.guild.members.fetch(interaction.user.id).catch(() => null) : null;
      const perms = member ? channel.permissionsFor(member) : null;
      if (!channel || !perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
        return interaction.editReply({ content: "I can't find that message, or you don't have access to it." });
      }

      const message = await channel.messages.fetch(messageId).catch(() => null);
      if (!message) return interaction.editReply({ content: "I can't find that message, or you don't have access to it." });

      const keys = new Set(items.map((i) => i.key));
      for (const item of extractFromMessage(message)) if (!keys.has(item.key)) items.push(item);
    }

    await replyWithLoot(interaction, items, "No custom emoji, stickers or GIFs found.");
  }
};
