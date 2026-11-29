const { ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder } = require("discord.js");
const db = require("../../../db/db");
const { setState, getState, clearState } = require("../pendingState");

const SCOPE_ALL_BUTTON_ID = "ab:purge:all";
const SCOPE_ONE_BUTTON_ID = "ab:purge:one";
const USER_SELECT_ID = "ab:purge:user";
const CONFIRM_BUTTON_ID = "ab:purge:confirm";
const CANCEL_BUTTON_ID = "ab:purge:cancel";

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(SCOPE_ALL_BUTTON_ID).setLabel("Purge ALL agents' DMs").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(SCOPE_ONE_BUTTON_ID).setLabel("Purge ONE agent's DMs...").setStyle(ButtonStyle.Secondary)
    )
  ];
}

function confirmComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(CONFIRM_BUTTON_ID).setLabel("Confirm — cannot be undone").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(CANCEL_BUTTON_ID).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
    )
  ];
}

// Every discord_id we have any record of having DM'd — see the equivalent
// comment previously in the standalone /purge-dms command.
function candidateDiscordIds() {
  const rows = db
    .prepare(
      `SELECT discord_id FROM dm_threads
       UNION
       SELECT discord_id FROM users
       UNION
       SELECT agent_discord_id AS discord_id FROM meetups`
    )
    .all();
  return rows.map((r) => r.discord_id);
}

async function purgeDmChannel(dmChannel, botId) {
  let deleted = 0;
  let before;

  for (;;) {
    const batch = await dmChannel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch || batch.size === 0) break;

    for (const msg of batch.values()) {
      if (msg.author.id === botId) {
        const ok = await msg.delete().then(() => true, () => false);
        if (ok) {
          deleted++;
          db.prepare("DELETE FROM dm_relay_messages WHERE dm_message_id = ?").run(msg.id);
        }
      }
    }

    before = batch.last().id;
    if (batch.size < 100) break;
  }

  return deleted;
}

function handleScopeAll(interaction) {
  setState(interaction.message.id, { scopedAgent: null });
  return interaction.update({
    content: "This permanently deletes every message CCN has ever sent to **every known agent** in DMs. It does **not** touch anything in the server, and it cannot be undone.",
    components: confirmComponents()
  });
}

function handleScopeOnePrompt(interaction) {
  return interaction.update({
    content: "Pick the agent to scope the purge to:",
    components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Agent..."))]
  });
}

function handleUserSelect(interaction) {
  const agent = interaction.users.first();
  setState(interaction.message.id, { scopedAgent: agent });
  return interaction.update({
    content: `This permanently deletes every message CCN has ever sent to **${agent.tag}** in DMs. It does **not** touch anything in the server, and it cannot be undone.`,
    components: confirmComponents()
  });
}

function handleCancel(interaction) {
  clearState(interaction.message.id);
  return interaction.update({ content: "Cancelled — nothing was deleted.", components: [] });
}

async function handleConfirm(interaction) {
  const { scopedAgent } = getState(interaction.message.id);
  clearState(interaction.message.id);

  await interaction.update({ content: "Purging...", components: [] });

  const targetIds = scopedAgent ? [scopedAgent.id] : candidateDiscordIds();
  const botId = interaction.client.user.id;

  let usersWithDeletions = 0;
  let usersSkipped = 0;
  let totalDeleted = 0;

  for (const discordId of targetIds) {
    const user = await interaction.client.users.fetch(discordId).catch(() => null);
    const dmChannel = user ? await user.createDM().catch(() => null) : null;
    if (!dmChannel) {
      usersSkipped++;
      continue;
    }

    const deleted = await purgeDmChannel(dmChannel, botId);
    totalDeleted += deleted;
    if (deleted > 0) usersWithDeletions++;
  }

  console.log(
    `/a purge-dms run by ${interaction.user.tag}: ${totalDeleted} message(s) deleted across ${usersWithDeletions} user(s)` +
      (scopedAgent ? ` (scoped to ${scopedAgent.tag})` : ` (${targetIds.length} candidate(s), ${usersSkipped} unreachable)`)
  );

  await interaction.editReply({
    content: `Deleted ${totalDeleted} message${totalDeleted === 1 ? "" : "s"} CCN sent, across ${usersWithDeletions} user DM${
      usersWithDeletions === 1 ? "" : "s"
    }.${!scopedAgent && usersSkipped ? ` (${usersSkipped} known agent(s) had no reachable DM.)` : ""}`
  });
}

module.exports = {
  SCOPE_ALL_BUTTON_ID,
  SCOPE_ONE_BUTTON_ID,
  USER_SELECT_ID,
  CONFIRM_BUTTON_ID,
  CANCEL_BUTTON_ID,
  components,
  handleScopeAll,
  handleScopeOnePrompt,
  handleUserSelect,
  handleCancel,
  handleConfirm
};
