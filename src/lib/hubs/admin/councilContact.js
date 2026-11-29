const { ActionRowBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const { getOrCreateThreadForUser, recordRelayMessage } = require("../../dmRelay");
const { setState, getState, clearState } = require("../pendingState");

const USER_SELECT_ID = "ab:cc:user";
const MODAL_ID = "ab:cc:modal";

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Member to contact...")
    )
  ];
}

// `image` comes from /a's own optional attachment option, captured
// at the top level and threaded in here since a modal can't collect a file.
function handleUserSelect(interaction, image) {
  const member = interaction.users.first();
  setState(interaction.message.id, { member, image });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Message ${member.tag}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("message")
            .setLabel("Message to DM them")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(2000)
            .setRequired(true)
        )
      )
  );
}

async function handleModalSubmit(interaction) {
  const { member, image } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!member) {
    return interaction.update({ content: "Something went wrong — the selected member was lost. Start over with `/a`.", components: [] });
  }

  const content = interaction.fields.getTextInputValue("message");
  await interaction.update({ content: `Sending to ${member.tag}...`, components: [] });

  const sentDm = await member.send({ content, files: image ? [image.url] : undefined }).catch(() => null);
  const delivered = Boolean(sentDm);

  const thread = await getOrCreateThreadForUser(interaction.client, member).catch(() => null);
  if (thread) {
    const sentThreadMsg = await thread
      .send({
        content: `**[Council — ${interaction.user.tag}]:** ${content}${delivered ? "" : "\n\n⚠ This DM failed to deliver — the member's DMs may be closed."}`,
        files: image ? [image.url] : undefined
      })
      .catch(() => null);

    if (sentDm && sentThreadMsg) recordRelayMessage(member.id, sentDm.id, sentThreadMsg.id);
  }

  await interaction.editReply({
    content: delivered
      ? `Message sent to ${member.tag}${thread ? ` — logged in ${thread}` : ""}.`
      : `Could not DM ${member.tag} (their DMs may be closed)${thread ? `, but it was logged in ${thread}` : ""}.`
  });
}

module.exports = { USER_SELECT_ID, MODAL_ID, components, handleUserSelect, handleModalSubmit };
