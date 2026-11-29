const {
  ActionRowBuilder,
  ChannelSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits
} = require("discord.js");
const { setState, getState, clearState } = require("../pendingState");

const CHANNEL_SELECT_ID = "ab:echo:channel";
const MODAL_ID = "ab:echo:modal";

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder().setCustomId(CHANNEL_SELECT_ID).setPlaceholder("Channel to echo into...").addChannelTypes(ChannelType.GuildText)
    )
  ];
}

function handleChannelSelect(interaction) {
  const channel = interaction.channels.first();
  setState(interaction.message.id, { channelId: channel.id, channelName: channel.name });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Echo into #${channel.name}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("message")
            .setLabel("Message")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(2000) // Discord's own message content cap
            .setRequired(true)
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { channelId, channelName } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!channelId) {
    return interaction.update({ content: "Something went wrong — the selected channel was lost. Start over with `/a`.", components: [] });
  }

  const content = interaction.fields.getTextInputValue("message");

  // Ack before any network I/O below (channel fetch, permission check, the
  // send itself) — Discord's 3-second first-response window can't survive
  // real I/O ahead of it on this machine's known intermittent latency (see
  // memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Echoing...", components: [] });

  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    return interaction.editReply({ content: `#${channelName} no longer exists.` });
  }

  const botMember = channel.guild.members.me;
  if (botMember && !channel.permissionsFor(botMember).has(PermissionFlagsBits.SendMessages)) {
    return interaction.editReply({ content: `I don't have permission to send messages in #${channelName}.` });
  }

  const sent = await channel.send({ content }).catch(() => null);

  console.log(`Echo run by ${interaction.user.tag} into #${channelName}: ${content.slice(0, 100)}`);
  await interaction.editReply({
    content: sent ? `Echoed into ${channel}.` : `Failed to send into #${channelName} — check my permissions there.`
  });
}

module.exports = { CHANNEL_SELECT_ID, MODAL_ID, components, handleChannelSelect, handleModalSubmit };
