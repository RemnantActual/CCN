const {
  ActionRowBuilder,
  ChannelSelectMenuBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits
} = require("discord.js");
const { announcementEmbed, ANNOUNCEMENT_COLORS, DEFAULT_ANNOUNCEMENT_COLOR } = require("../../embeds");
const { setState, getState, clearState } = require("../pendingState");

// Flow: channel-select -> color-select -> modal (title/body) -> post. The
// color has to be its own step ahead of the modal because a single
// interaction can't both update() the message and showModal().
const CHANNEL_SELECT_ID = "ab:announce:channel";
const COLOR_SELECT_ID = "ab:announce:color";
const MODAL_ID = "ab:announce:modal";

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder().setCustomId(CHANNEL_SELECT_ID).setPlaceholder("Channel to announce into...").addChannelTypes(ChannelType.GuildText)
    )
  ];
}

function colorSelectComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(COLOR_SELECT_ID)
        .setPlaceholder("Embed color...")
        .addOptions(
          Object.entries(ANNOUNCEMENT_COLORS).map(([key, meta]) => ({
            label: meta.label,
            value: key,
            emoji: meta.emoji,
            default: key === DEFAULT_ANNOUNCEMENT_COLOR
          }))
        )
    )
  ];
}

function handleChannelSelect(interaction) {
  const channel = interaction.channels.first();
  setState(interaction.message.id, { channelId: channel.id, channelName: channel.name });

  return interaction.update({ content: `Announcing in #${channel.name} — pick an embed color:`, components: colorSelectComponents() });
}

function handleColorSelect(interaction) {
  const { channelName } = getState(interaction.message.id);
  if (!channelName) {
    return interaction.update({ content: "Something went wrong — the selected channel was lost. Start over with `/a`.", components: [] });
  }

  setState(interaction.message.id, { color: interaction.values[0] });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Announce in #${channelName}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("title").setLabel("Title").setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(true) // Discord's own embed-title cap
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("body").setLabel("Body").setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(true) // under Discord's 4096 embed-description cap, and 4000 is the modal Paragraph field's own hard limit
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { channelId, channelName, color } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!channelId) {
    return interaction.update({ content: "Something went wrong — the selected channel was lost. Start over with `/a`.", components: [] });
  }

  const title = interaction.fields.getTextInputValue("title").trim();
  const body = interaction.fields.getTextInputValue("body").trim();

  // Ack before any network I/O below (channel fetch, permission check, the
  // send itself) — Discord's 3-second first-response window can't survive
  // real I/O ahead of it on this machine's known intermittent latency (see
  // memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Posting announcement...", components: [] });

  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    return interaction.editReply({ content: `#${channelName} no longer exists.` });
  }

  // Checks BOTH SendMessages and EmbedLinks, unlike echo.js (which only
  // needs SendMessages since it sends raw content) -- this posts an embed,
  // and a missing Embed Links permission would otherwise fail the send.
  const botMember = channel.guild.members.me;
  if (botMember) {
    const perms = channel.permissionsFor(botMember);
    if (!perms.has(PermissionFlagsBits.SendMessages) || !perms.has(PermissionFlagsBits.EmbedLinks)) {
      return interaction.editReply({ content: `I need both Send Messages and Embed Links in #${channelName}.` });
    }
  }

  const sent = await channel.send({ embeds: [announcementEmbed(title, body, color)] }).catch(() => null);

  console.log(`Announcement posted by ${interaction.user.tag} into #${channelName} (${color ?? DEFAULT_ANNOUNCEMENT_COLOR}): ${title}`);
  await interaction.editReply({
    content: sent ? `Announced in ${channel}.` : `Failed to send into #${channelName} — check my permissions there.`
  });
}

module.exports = { CHANNEL_SELECT_ID, COLOR_SELECT_ID, MODAL_ID, components, handleChannelSelect, handleColorSelect, handleModalSubmit };
