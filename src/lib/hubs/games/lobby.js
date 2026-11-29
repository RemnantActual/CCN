const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, MessageFlags } = require("discord.js");
const db = require("../../../db/db");
const { isCouncil } = require("../../permissions");
const { gameLobbyEmbed } = require("../../embeds");
const { startRound, deleteCurrentMessage } = require("./cardGame");

const MIN_PLAYERS = 3;

// Long-lived, bare "game:" prefix (not "gm:"-scoped) -- a lobby/game outlives
// the /games invocation that created it, same reasoning as task.js's "task:"
// buttons. Routed directly at the top of interactionCreate.js.
const JOIN_BUTTON_ID = "game:join:";
const LEAVE_BUTTON_ID = "game:leave:";
const START_BUTTON_ID = "game:start:";
const CANCEL_BUTTON_ID = "game:cancel:";
const CANCEL_CONFIRM_ID = "game:cancel:confirm:";
const CANCEL_CANCEL_ID = "game:cancel:cancel:";

function lobbyComponents(game) {
  const playerIds = JSON.parse(game.player_ids || "[]");
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(JOIN_BUTTON_ID + game.id).setLabel("Join").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(LEAVE_BUTTON_ID + game.id).setLabel("Leave").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(CANCEL_BUTTON_ID + game.id).setLabel("Cancel").setStyle(ButtonStyle.Danger)
  );
  if (playerIds.length >= MIN_PLAYERS) {
    row.addComponents(new ButtonBuilder().setCustomId(START_BUTTON_ID + game.id).setLabel("Start now").setStyle(ButtonStyle.Primary));
  }
  return [row];
}

function hostOrCouncil(interaction, game) {
  return interaction.user.id === game.host_id || isCouncil(interaction.member);
}

// Creates the lobby: thread + DB row + first lobby message. `interaction` is
// the /games picker button click (from games.js) -- already `.update()`d to
// an ack by the caller before this runs, so this closes out via editReply.
async function createLobby(interaction) {
  const channel = interaction.channel;

  // Guard chain checked before ever calling .threads.create(), not just
  // wrapped in .catch() -- same reasoning as task.js: calling it on a
  // ThreadChannel throws synchronously, and a DM channel has no .threads.
  if (!interaction.inGuild()) {
    return interaction.editReply({ content: "Games can only be started in a server channel, not a DM." });
  }
  if (channel.isThread()) {
    return interaction.editReply({ content: "Games can't be started from inside another thread — run `/games` in a regular channel." });
  }
  if (channel.type !== ChannelType.GuildText) {
    return interaction.editReply({ content: "Games can only be started in a standard text channel." });
  }
  const botMember = channel.guild.members.me;
  if (botMember && !channel.permissionsFor(botMember).has(PermissionFlagsBits.CreatePublicThreads)) {
    return interaction.editReply({
      content: 'I don\'t have permission to create public threads in this channel — ask an admin to grant "Create Public Threads" here.'
    });
  }

  const thread = await channel.threads
    .create({
      name: "🎉 Fill in the Blank",
      type: ChannelType.PublicThread,
      reason: `Game lobby started by ${interaction.user.tag}`
    })
    .catch((err) => {
      console.log(`Games: failed to create lobby thread: ${err.message}`);
      return null;
    });

  if (!thread) {
    return interaction.editReply({ content: "Couldn't create the game thread — check my permissions in this channel and try again." });
  }

  const info = db
    .prepare(`INSERT INTO games (thread_id, parent_channel_id, host_id, player_ids) VALUES (?, ?, ?, ?)`)
    .run(thread.id, channel.id, interaction.user.id, JSON.stringify([interaction.user.id]));

  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(info.lastInsertRowid);

  const lobbyMessage = await thread.send({ embeds: [gameLobbyEmbed(game)], components: lobbyComponents(game) }).catch((err) => {
    console.log(`Games: failed to post lobby message for game ${game.id}: ${err.message}`);
    return null;
  });

  if (lobbyMessage) {
    db.prepare("UPDATE games SET message_id = ? WHERE id = ?").run(lobbyMessage.id, game.id);
  }

  await interaction.editReply({ content: `Lobby created: ${thread}` });
}

async function refreshLobbyMessage(interaction, game) {
  const thread = await interaction.client.channels.fetch(game.thread_id).catch(() => null);
  if (!thread || !game.message_id) return;
  const message = await thread.messages.fetch(game.message_id).catch(() => null);
  if (message) await message.edit({ embeds: [gameLobbyEmbed(game)], components: lobbyComponents(game) }).catch(() => {});
}

async function handleJoin(interaction) {
  const gameId = interaction.customId.slice(JOIN_BUTTON_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  if (!game || game.status !== "lobby") {
    return interaction.reply({ content: "This lobby is no longer accepting players.", flags: MessageFlags.Ephemeral });
  }
  const playerIds = JSON.parse(game.player_ids || "[]");
  if (playerIds.includes(interaction.user.id)) {
    return interaction.reply({ content: "You're already in this lobby.", flags: MessageFlags.Ephemeral });
  }

  playerIds.push(interaction.user.id);
  db.prepare("UPDATE games SET player_ids = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(playerIds), gameId);
  const updated = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  // Ack before the network calls below (thread fetch, member add), not
  // after — same reasoning as checkins.js's handlePokeButton and poke.js's
  // handleMissedCheckinPokeButton: Discord's 3-second first-response window
  // can't survive real I/O ahead of it on this machine's known latency.
  await interaction.deferUpdate();

  const thread = await interaction.client.channels.fetch(game.thread_id).catch(() => null);
  if (thread) await thread.members.add(interaction.user.id).catch(() => {});

  await refreshLobbyMessage(interaction, updated);
}

async function handleLeave(interaction) {
  const gameId = interaction.customId.slice(LEAVE_BUTTON_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  if (!game || game.status !== "lobby") {
    return interaction.reply({ content: "This lobby is no longer open.", flags: MessageFlags.Ephemeral });
  }
  if (interaction.user.id === game.host_id) {
    return interaction.reply({ content: "As host, you can't leave — use Cancel to end the game instead.", flags: MessageFlags.Ephemeral });
  }
  const playerIds = JSON.parse(game.player_ids || "[]");
  if (!playerIds.includes(interaction.user.id)) {
    return interaction.reply({ content: "You're not in this lobby.", flags: MessageFlags.Ephemeral });
  }

  const nextPlayerIds = playerIds.filter((id) => id !== interaction.user.id);
  db.prepare("UPDATE games SET player_ids = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(nextPlayerIds), gameId);
  const updated = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  await interaction.deferUpdate();
  await refreshLobbyMessage(interaction, updated);
}

async function handleStart(interaction) {
  const gameId = interaction.customId.slice(START_BUTTON_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  if (!game || game.status !== "lobby") {
    return interaction.reply({ content: "This lobby is no longer open.", flags: MessageFlags.Ephemeral });
  }
  if (!hostOrCouncil(interaction, game)) {
    return interaction.reply({ content: "Only the host (or Council) can start this game.", flags: MessageFlags.Ephemeral });
  }
  const playerIds = JSON.parse(game.player_ids || "[]");
  if (playerIds.length < MIN_PLAYERS) {
    return interaction.reply({ content: `Need at least ${MIN_PLAYERS} players to start (currently ${playerIds.length}).`, flags: MessageFlags.Ephemeral });
  }

  await interaction.deferUpdate();
  await deleteCurrentMessage(interaction.client, game);
  await startRound(interaction.client, gameId, 1);
}

async function handleCancelButton(interaction) {
  const gameId = interaction.customId.slice(CANCEL_BUTTON_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  if (!game || ["finished", "cancelled"].includes(game.status)) {
    return interaction.reply({ content: "This game is already over.", flags: MessageFlags.Ephemeral });
  }
  if (!hostOrCouncil(interaction, game)) {
    return interaction.reply({ content: "Only the host (or Council) can end this game.", flags: MessageFlags.Ephemeral });
  }

  // Fresh ephemeral reply, not an edit to the shared lobby/round message --
  // same reasoning as task.js's Mark Complete confirm: the source button
  // lives on a public message everyone can see, so flashing a confirm prompt
  // there would show everyone the host's in-progress decision.
  return interaction.reply({
    content: "End this game now? All progress is lost — this can't be undone.",
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(CANCEL_CONFIRM_ID + gameId).setLabel("Confirm — end game").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(CANCEL_CANCEL_ID + gameId).setLabel("Keep playing").setStyle(ButtonStyle.Secondary)
      )
    ],
    flags: MessageFlags.Ephemeral
  });
}

async function handleCancelConfirm(interaction) {
  const gameId = interaction.customId.slice(CANCEL_CONFIRM_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

  if (!game) {
    return interaction.update({ content: "This game no longer exists.", components: [] });
  }

  await interaction.update({ content: "Ending game...", components: [] });

  db.prepare("UPDATE games SET status = 'cancelled', phase_deadline_at = NULL, updated_at = datetime('now') WHERE id = ?").run(gameId);

  // Clear out whatever the live lobby/round message was too -- a cancelled
  // game shouldn't leave a dangling half-finished round sitting next to the
  // cancellation notice, same reasoning as every other phase transition.
  await deleteCurrentMessage(interaction.client, game);

  const thread = await interaction.client.channels.fetch(game.thread_id).catch(() => null);
  if (thread) {
    await thread.send(`🛑 Game ended by ${interaction.user}.`).catch(() => {});
    await thread.setArchived(true).catch(() => {});
    await thread.setLocked(true).catch(() => {});
  }

  await interaction.editReply({ content: "Game ended." });
}

async function handleCancelCancel(interaction) {
  await interaction.update({ content: "Still playing.", components: [] });
}

module.exports = {
  MIN_PLAYERS,
  JOIN_BUTTON_ID,
  LEAVE_BUTTON_ID,
  START_BUTTON_ID,
  CANCEL_BUTTON_ID,
  CANCEL_CONFIRM_ID,
  CANCEL_CANCEL_ID,
  lobbyComponents,
  hostOrCouncil,
  createLobby,
  handleJoin,
  handleLeave,
  handleStart,
  handleCancelButton,
  handleCancelConfirm,
  handleCancelCancel
};
