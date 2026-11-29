const { ContextMenuCommandBuilder, ApplicationCommandType, PermissionFlagsBits, MessageFlags } = require("discord.js");
const config = require("../config");
const { quoteEmbed } = require("../lib/embeds");

// Message context-menu command (right-click a message -> Apps -> Quote), not
// a slash command -- same `data`/`execute` shape as every other command file
// so index.js picks it up with no special-casing, but dispatched from
// interactionCreate.js's isMessageContextMenuCommand branch rather than
// isChatInputCommand. Open to everyone, no tier check.
//
// `global: true` tells deploy-commands.js to register this one via Discord's
// global command endpoint instead of the guild-scoped one every other
// command uses -- picked up by an app install rather than being tied to
// GUILD_ID. Global registration can take up to an hour to propagate after a
// deploy, unlike guild commands (near-instant).

module.exports = {
  global: true,
  data: new ContextMenuCommandBuilder().setName("Quote").setType(ApplicationCommandType.Message),

  async execute(interaction) {
    const message = interaction.targetMessage;

    if (!message.content && message.attachments.size === 0) {
      return interaction.reply({ content: "That message has nothing to quote.", flags: MessageFlags.Ephemeral });
    }

    // Ack before any network I/O below (the channel fetch and send) -- see
    // memory: ccn-bot-ack-before-network-io.
    await interaction.reply({ content: "Quoting...", flags: MessageFlags.Ephemeral });

    const channel = await interaction.client.channels.fetch(config.channels.quotes).catch(() => null);
    if (!channel) {
      return interaction.editReply({ content: "The quotes channel is missing or I can't see it -- check `channels.quotes` in config.json." });
    }

    const botMember = channel.guild.members.me;
    if (botMember && !channel.permissionsFor(botMember).has(PermissionFlagsBits.SendMessages)) {
      return interaction.editReply({ content: "I don't have permission to send messages in the quotes channel." });
    }

    const sent = await channel.send({ embeds: [quoteEmbed(message, interaction.user)] }).catch(() => null);

    await interaction.editReply({ content: sent ? `Quoted to ${channel}.` : "Failed to post the quote -- check my permissions there." });
  }
};
