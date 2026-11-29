const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require("discord.js");
const config = require("../../../config");
const uploads = require("../../uploads");
const { isCouncil } = require("../../permissions");

// /a Uploads (Council): the YouTube channels whose new videos get announced
// in channels.announcements. Add takes a link, @handle or channel ID; the
// lookup is network I/O, so the modal submit defers first.

const ADD_ID = "ab:uploads:add";
const MODAL_ID = "ab:uploads:modal";
const REMOVE_SELECT_ID = "ab:uploads:remove";

function panel(note = "") {
  const channels = uploads.listChannels();
  const list = channels.length
    ? channels.map((c) => `• **${c.label}** · [channel](https://www.youtube.com/channel/${c.channel_id})`).join("\n").slice(0, 1600)
    : "_None yet._";
  const components = [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(ADD_ID).setLabel("Add channel").setStyle(ButtonStyle.Success))];
  if (channels.length) {
    components.unshift(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(REMOVE_SELECT_ID)
          .setPlaceholder("Remove a channel…")
          .addOptions(channels.slice(0, 25).map((c) => ({ label: c.label.slice(0, 100), value: c.channel_id })))
      )
    );
  }
  return {
    content: `${note ? note + "\n\n" : ""}**YouTube uploads** → <#${config.channels.announcements}> (checked every 10 minutes)\n${list}`,
    embeds: [],
    components
  };
}

const start = (interaction) => interaction.update(panel());

const denyTier = (interaction) => interaction.reply({ content: "This requires All-Knowing Council tier.", flags: MessageFlags.Ephemeral });

async function handleButton(interaction) {
  if (!isCouncil(interaction.member)) return denyTier(interaction);
  if (interaction.customId === ADD_ID) {
    return interaction.showModal(
      new ModalBuilder()
        .setCustomId(MODAL_ID)
        .setTitle("Add a YouTube channel")
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId("channel")
              .setLabel("Channel link, @handle, or channel ID")
              .setPlaceholder("https://www.youtube.com/@example")
              .setStyle(TextInputStyle.Short)
              .setMaxLength(200)
              .setRequired(true)
          )
        )
    );
  }
}

async function handleSelect(interaction) {
  if (!isCouncil(interaction.member)) return denyTier(interaction);
  if (interaction.customId === REMOVE_SELECT_ID) {
    const removed = uploads.removeChannel(interaction.values[0]);
    return interaction.update(panel(removed ? "Channel removed." : "That channel was already gone."));
  }
}

async function handleModal(interaction) {
  if (!isCouncil(interaction.member)) return denyTier(interaction);
  // Ack before the YouTube lookup (memory: ccn-bot-ack-before-network-io).
  await interaction.deferUpdate();
  const result = await uploads.addChannel(interaction.fields.getTextInputValue("channel"), interaction.user.id);
  if (result.error) return interaction.editReply(panel(`⚠️ ${result.error}`));
  return interaction.editReply(
    panel(result.added ? `Added **${result.label}**. Its existing videos were skipped; new uploads will be announced.` : `**${result.label}** is already on the list.`)
  );
}

module.exports = { MODAL_IDS: [MODAL_ID], start, handleButton, handleSelect, handleModal, isUploadsComponent: (id) => id.startsWith("ab:uploads:") };
