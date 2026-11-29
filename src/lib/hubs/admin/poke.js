const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const config = require("../../../config");
const db = require("../../../db/db");
const checkin = require("../menu/checkin");
const { pokeResponseEmbed } = require("../../embeds");
const { requireTier } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");

const MODAL_ID = "ab:poke:modal";

// Buttons sent on the poke DM itself, not scoped to the /a
// launcher (there isn't one by the time the agent sees this — it's a
// standalone DM). Global "poke:" prefix, routed at the top level in
// interactionCreate.js. The clicker is always the poked agent themselves
// (nobody else can see or act on their own DM), so no state needs bridging.
const CHECKIN_BUTTON_ID = "poke:checkin";
const LATER_BUTTON_ID = "poke:later";
const NEVER_BUTTON_ID = "poke:never";

// Shown on the missed-checkin sweep's alert message (see scheduler.js) — a
// third "poke:" family, long-lived like the DM buttons above but pointed the
// other way: this one's clicked by an admin, not the poked agent, and
// encodes the target's discord id directly since there's no hub flow/state
// to bridge it through (the sweep posts this with no interaction at all).
const MISSED_POKE_BUTTON_ID = "poke:missed:"; // + discordId

// Opened from /a Checkins' "Poke" button, once an agent is picked there.
function showModalFor(interaction, agent) {
  setState(interaction.message.id, { agent });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle(`Poke ${agent.tag}`.slice(0, 45))
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("message")
            .setLabel("Optional note")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(500)
            .setRequired(false)
        )
      )
  );
}

function pokeDmComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(CHECKIN_BUTTON_ID).setLabel("Check in now").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(LATER_BUTTON_ID).setLabel("I'll do it later").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(NEVER_BUTTON_ID).setLabel("Over my dead body").setStyle(ButtonStyle.Danger)
    )
  ];
}

// Shared by both poke entry points (the /a modal flow below, and
// the one-click missed-checkin button further down) — `agent` is a User.
// Each delivered DM is recorded in poke_dms so clearPokeDms() can delete it
// once it's stale.
async function sendPokeDm(agent, note) {
  const content = `Reminder: please check in when you get a chance — hit the button below, or run \`/m\` → Checkin.${note ? `\n\n${note}` : ""}`;
  return agent
    .send({ content, components: pokeDmComponents() })
    .then((message) => {
      db.prepare("INSERT INTO poke_dms (discord_id, channel_id, message_id) VALUES (?, ?, ?)").run(
        agent.id,
        message.channelId,
        message.id
      );
      return true;
    })
    .catch(() => false);
}

// Called by the missed-checkin sweep when it raises a fresh alert for an
// agent — any poke DMs from the previous window are stale by then. Rows are
// deleted first (same overlapping-sweep reasoning as the reminder sweeps in
// scheduler.js), then the messages, best-effort: the agent may have closed
// DMs or the message may already be gone.
async function clearPokeDms(client, discordId) {
  const rows = db.prepare("SELECT * FROM poke_dms WHERE discord_id = ?").all(discordId);
  if (rows.length === 0) return;
  db.prepare("DELETE FROM poke_dms WHERE discord_id = ?").run(discordId);

  for (const row of rows) {
    const channel = await client.channels.fetch(row.channel_id).catch(() => null);
    if (channel) await channel.messages.delete(row.message_id).catch(() => {});
  }
}

async function handleModalSubmit(interaction) {
  const { agent } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }

  const note = interaction.fields.getTextInputValue("message").trim() || null;

  await interaction.update({ content: "Poking...", components: [] });

  const delivered = await sendPokeDm(agent, note);

  await interaction.editReply({
    content: delivered ? `Poked ${agent.tag} to check in.` : `Could not DM ${agent.tag} (their DMs may be closed).`
  });
}

// One-click alternative to the modal flow above, for the missed-checkin
// alert specifically — no note field, just an immediate poke, since the
// whole point is cutting out the manual /a → Checkins → user-select → modal
// round-trip for the common case.
function missedCheckinPokeButton(discordId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(MISSED_POKE_BUTTON_ID + discordId).setLabel("👉 Poke to check in").setStyle(ButtonStyle.Primary)
  );
}

async function handleMissedCheckinPokeButton(interaction) {
  const tier = await requireTier(interaction, "trustedFew");
  if (!tier) return;

  // Ack immediately, before any real network I/O below (fetching the user,
  // sending the DM) -- Discord only allows 3 seconds for the first response,
  // and this bot's host machine has known intermittent latency (see memory:
  // ccn-bot-dns-flakiness) that can easily blow through that window,
  // producing "Unknown interaction" if the ack waits on that work first.
  // deferUpdate() buys the usual 15-minute editReply()/followUp() window instead.
  await interaction.deferUpdate();

  const discordId = interaction.customId.slice(MISSED_POKE_BUTTON_ID.length);
  const agent = await interaction.client.users.fetch(discordId).catch(() => null);
  if (!agent) {
    return interaction.followUp({ content: "Couldn't find that agent — they may have left the server.", flags: MessageFlags.Ephemeral });
  }

  const delivered = await sendPokeDm(agent, null);

  // Disable the button and note who poked (or that it failed), right on the
  // alert itself, so a second admin glancing at the channel doesn't also
  // poke the same agent — this doesn't stop anyone re-poking later (e.g. via
  // /a) if the agent still hasn't checked in, just avoids
  // duplicate clicks on this specific alert.
  const disabledRow = new ActionRowBuilder().addComponents(
    ButtonBuilder.from(interaction.message.components[0].components[0])
      .setDisabled(true)
      .setLabel(delivered ? `Poked by ${interaction.user.tag}` : `Poke by ${interaction.user.tag} failed (DMs closed)`)
  );
  await interaction.editReply({ components: [disabledRow] }).catch(() => {});

  await interaction.followUp({
    content: delivered ? `Poked ${agent.tag} to check in.` : `Could not DM ${agent.tag} (their DMs may be closed).`,
    flags: MessageFlags.Ephemeral
  });
}

async function reportToAdminAlerts(interaction, embed) {
  const alertChannel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  if (alertChannel) await alertChannel.send({ embeds: [embed] }).catch(() => {});
}

function handleCheckinButton(interaction) {
  return checkin.handleButton(interaction);
}

async function handleLaterButton(interaction) {
  await interaction.update({ content: "Okay — no rush. Check in whenever you're ready.", components: [] });
  await reportToAdminAlerts(interaction, pokeResponseEmbed(interaction.user, "later"));
}

async function handleNeverButton(interaction) {
  await interaction.update({ content: "Duly noted. 💀", components: [] });
  await reportToAdminAlerts(interaction, pokeResponseEmbed(interaction.user, "never"));
}

module.exports = {
  MODAL_ID,
  CHECKIN_BUTTON_ID,
  LATER_BUTTON_ID,
  NEVER_BUTTON_ID,
  MISSED_POKE_BUTTON_ID,
  showModalFor,
  handleModalSubmit,
  handleCheckinButton,
  handleLaterButton,
  handleNeverButton,
  missedCheckinPokeButton,
  handleMissedCheckinPokeButton,
  sendPokeDm,
  clearPokeDms
};
