const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags
} = require("discord.js");
const config = require("../../../config");
const { setState, getState, clearState } = require("../pendingState");

// The most destructive action in this bot by a wide margin — unlike
// purgeDms.js (which only ever touches messages CCN itself sent), this
// deletes real message history authored by anyone, and the "all channels"
// scope can wipe every standard text channel in the server in one run. Scope
// (one channel / all channels) is picked first, then which content types
// (text / photos / videos / stickers / voice messages, or narrower: only CCN's own
// messages / only CCN's check-in posts) count as purge targets, then a confirm
// step — Confirm/Cancel buttons for a single channel, but "all channels"
// additionally requires typing an out-of-band secret phrase (PURGE_ALL_CHANNELS_PHRASE
// in .env) into a modal that doesn't reveal what the phrase is, so a stray
// click can't nuke the whole server. See README.md's Admin Actions section
// for the operational writeup.

const SCOPE_ONE_BUTTON_ID = "ab:purge-channel:one";
const SCOPE_ALL_BUTTON_ID = "ab:purge-channel:all";
const CHANNEL_SELECT_ID = "ab:purge-channel:channel";
const TYPES_SELECT_ID = "ab:purge-channel:types";
const CONFIRM_BUTTON_ID = "ab:purge-channel:confirm";
const CANCEL_BUTTON_ID = "ab:purge-channel:cancel";
const CONFIRM_ALL_BUTTON_ID = "ab:purge-channel:confirm-all";
const CONFIRM_ALL_MODAL_ID = "ab:purge-channel:modal";

const TYPE_LABELS = {
  text: "Text messages",
  photos: "Photos",
  videos: "Videos",
  stickers: "Stickers",
  voice: "Voice messages",
  bot: "CCN's own messages",
  checkins: "CCN check-in posts"
};
const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(SCOPE_ONE_BUTTON_ID).setLabel("Purge ONE channel...").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(SCOPE_ALL_BUTTON_ID).setLabel("Purge ALL channels...").setStyle(ButtonStyle.Danger)
    )
  ];
}

function channelSelectComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder().setCustomId(CHANNEL_SELECT_ID).setPlaceholder("Channel to purge...").addChannelTypes(ChannelType.GuildText)
    )
  ];
}

function typeSelectComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(TYPES_SELECT_ID)
        .setPlaceholder("Content types to delete...")
        .setMinValues(1)
        .setMaxValues(Object.keys(TYPE_LABELS).length)
        .addOptions(
          { label: "Text messages", value: "text", description: "Any message with written content", default: true },
          { label: "Photos / images", value: "photos", description: "Messages with an image attachment" },
          { label: "Videos", value: "videos", description: "Messages with a video attachment" },
          { label: "Stickers", value: "stickers", description: "Messages that are or include a sticker" },
          { label: "Voice messages", value: "voice", description: "Discord voice-memo messages" },
          { label: "CCN's own messages", value: "bot", description: "Anything CCN posted (embeds, alerts, announcements)" },
          { label: "CCN check-in posts only", value: "checkins", description: "Check-in embeds, missed-check-in alerts, poke replies" }
        )
    )
  ];
}

function confirmComponents(scope) {
  const buttons =
    scope === "all"
      ? [
          new ButtonBuilder().setCustomId(CONFIRM_ALL_BUTTON_ID).setLabel("Confirm — requires phrase").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(CANCEL_BUTTON_ID).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
        ]
      : [
          new ButtonBuilder().setCustomId(CONFIRM_BUTTON_ID).setLabel("Confirm — cannot be undone").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(CANCEL_BUTTON_ID).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
        ];
  return [new ActionRowBuilder().addComponents(...buttons)];
}

function typesSummary(types) {
  return types.map((t) => TYPE_LABELS[t]).join(", ");
}

function handleScopeOne(interaction) {
  setState(interaction.message.id, { scope: "one" });
  return interaction.update({ content: "Pick the channel to purge:", components: channelSelectComponents() });
}

function handleScopeAll(interaction) {
  setState(interaction.message.id, { scope: "all" });
  return interaction.update({
    content: `⚠️ This targets **every standard text channel** in the server (except <#${config.channels.adminAlerts}>, where the results get posted — unless you pick *only* check-in posts). Pick which content types to remove:`,
    components: typeSelectComponents()
  });
}

function handleChannelSelect(interaction) {
  const channel = interaction.channels.first();
  setState(interaction.message.id, { channelId: channel.id, channelName: channel.name });
  return interaction.update({ content: `Which content types should be purged from <#${channel.id}>?`, components: typeSelectComponents() });
}

function handleTypeSelect(interaction) {
  const types = interaction.values;
  const { scope, channelId, channelName } = getState(interaction.message.id);
  setState(interaction.message.id, { types });

  const target = scope === "all" ? "**every standard text channel** in the server" : `<#${channelId}>`;
  return interaction.update({
    content: `This permanently deletes all **${typesSummary(types)}** in ${target}. This cannot be undone.`,
    components: confirmComponents(scope)
  });
}

function handleCancel(interaction) {
  clearState(interaction.message.id);
  return interaction.update({ content: "Cancelled — nothing was deleted.", components: [] });
}

// ---------- deletion engine ----------

function hasTextContent(msg) {
  return Boolean(msg.content && msg.content.trim().length > 0);
}

function hasImageAttachment(msg) {
  return msg.attachments.some((a) => a.contentType?.startsWith("image/"));
}

function hasVideoAttachment(msg) {
  return msg.attachments.some((a) => a.contentType?.startsWith("video/"));
}

function hasSticker(msg) {
  return msg.stickers.size > 0;
}

function isVoiceMessage(msg) {
  return msg.flags?.has(MessageFlags.IsVoiceMessage) ?? false;
}

function isOwnMessage(msg) {
  return msg.author?.id === msg.client.user.id;
}

// CCN's check-in traffic: the green "✅ @user checked in." embed (menu/checkin.js
// via embeds.checkinEmbed), the scheduler's "Missed check-in:" alert, and the
// "responded to a poke" embeds (embeds.pokeResponseEmbed). Matched by the text
// those builders produce, so keep this in sync if their wording changes.
function isCheckinMessage(msg) {
  if (!isOwnMessage(msg)) return false;
  if (msg.content?.startsWith("Missed check-in:")) return true;
  return msg.embeds.some((e) => {
    const d = e.description || "";
    return /^✅ .+ checked in./.test(d) || / responded to a poke: /.test(d);
  });
}

function messageMatchesTypes(msg, types) {
  if (types.includes("bot") && isOwnMessage(msg)) return true;
  if (types.includes("checkins") && isCheckinMessage(msg)) return true;
  if (types.includes("text") && hasTextContent(msg)) return true;
  if (types.includes("photos") && hasImageAttachment(msg)) return true;
  if (types.includes("videos") && hasVideoAttachment(msg)) return true;
  if (types.includes("stickers") && hasSticker(msg)) return true;
  if (types.includes("voice") && isVoiceMessage(msg)) return true;
  return false;
}

function botCanManage(channel) {
  const me = channel.guild.members.me;
  return Boolean(me && channel.permissionsFor(me).has(PermissionFlagsBits.ManageMessages));
}

// Deletes an arbitrary list of messages from one channel: under two weeks
// old via bulkDelete (≤100 per call), older ones one at a time. Returns how
// many were actually deleted. Shared with encryption.js.
async function deleteMessages(channel, msgs) {
  let deleted = 0;
  const fresh = msgs.filter((msg) => Date.now() - msg.createdTimestamp < TWO_WEEKS_MS);
  const stale = msgs.filter((msg) => Date.now() - msg.createdTimestamp >= TWO_WEEKS_MS);

  for (let i = 0; i < fresh.length; i += 100) {
    const result = await channel.bulkDelete(fresh.slice(i, i + 100), true).catch(() => null);
    if (result) deleted += result.size;
  }
  for (const msg of stale) {
    const ok = await msg.delete().then(() => true, () => false);
    if (ok) deleted++;
  }
  return deleted;
}

// Walks the channel's full history oldest-permission-allowing, batching 100
// at a time. Matched messages under two weeks old go through bulkDelete
// (fast, one call per ≤100); older matches are deleted one at a time (all
// Discord allows for messages past the bulk-delete cutoff) — a full history
// purge is likely mostly "old", so this can legitimately take a long time
// for a busy channel, which is why callers don't rely on the interaction
// token still being valid by the time this resolves.
async function purgeChannelMessages(channel, types) {
  let deleted = 0;
  let before;

  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch || batch.size === 0) break;

    const matched = [...batch.values()].filter((msg) => messageMatchesTypes(msg, types));
    deleted += await deleteMessages(channel, matched);

    before = batch.last().id;
    if (batch.size < 100) break;
  }

  return deleted;
}

// The admin alerts channel is normally spared so purge results/audit trail
// survive — but missed-check-in alerts (and check-ins, if no dedicated
// channel is configured) live there, so a check-ins-only sweep includes it.
async function purgeAllChannels(guild, types) {
  const channels = await guild.channels.fetch();
  const includeAdminAlerts = types.every((t) => t === "checkins");
  const textChannels = [...channels.values()].filter(
    (c) => c && c.type === ChannelType.GuildText && (includeAdminAlerts || c.id !== config.channels.adminAlerts)
  );

  let totalDeleted = 0;
  let channelsSwept = 0;
  let channelsSkipped = 0;

  for (const channel of textChannels) {
    if (!botCanManage(channel)) {
      channelsSkipped++;
      continue;
    }
    const deleted = await purgeChannelMessages(channel, types).catch((err) => {
      console.log(`Purge Channel: failed sweeping #${channel.name}: ${err.message}`);
      return 0;
    });
    totalDeleted += deleted;
    channelsSwept++;
  }

  return { totalDeleted, channelsSwept, channelsSkipped, totalChannels: textChannels.length };
}

async function reportToAdminAlerts(interaction, content) {
  const alertChannel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  if (alertChannel) await alertChannel.send({ content }).catch(() => {});
}

// ---------- confirm: single channel (Confirm/Cancel buttons, no phrase) ----------

async function handleConfirm(interaction) {
  const { channelId, channelName, types } = getState(interaction.message.id);
  clearState(interaction.message.id);

  // Ack before any network I/O below (channel fetch, permission check) --
  // Discord's 3-second first-response window can't survive real I/O ahead
  // of it on this machine's known intermittent latency.
  await interaction.update({ content: "Checking permissions...", components: [] });

  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    return interaction.editReply({ content: "That channel no longer exists." });
  }
  if (!botCanManage(channel)) {
    return interaction.editReply({ content: `I don't have Manage Messages in #${channelName} — ask an admin to grant it.` });
  }

  await interaction.editReply({ content: "Purging..." });

  const deleted = await purgeChannelMessages(channel, types);

  const summary = `Purged **${typesSummary(types)}** from #${channelName}: ${deleted} message${deleted === 1 ? "" : "s"} deleted (by ${interaction.user}).`;
  console.log(`Purge Channel run by ${interaction.user.tag}: ${summary}`);
  await interaction.editReply({ content: summary }).catch(() => {});
  await reportToAdminAlerts(interaction, summary);
}

// ---------- confirm: all channels (phrase-gated modal) ----------

function handleConfirmAllButton(interaction) {
  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(CONFIRM_ALL_MODAL_ID)
      .setTitle("Confirm: Purge ALL Channels")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("phrase").setLabel("Confirmation phrase").setStyle(TextInputStyle.Short).setRequired(true)
        )
      )
  );
}

async function handleConfirmAllModalSubmit(interaction) {
  const { types } = getState(interaction.message.id);
  clearState(interaction.message.id);
  const expected = process.env.PURGE_ALL_CHANNELS_PHRASE;

  if (!expected) {
    return interaction.update({ content: "All-channels purge is disabled — PURGE_ALL_CHANNELS_PHRASE isn't configured in .env.", components: [] });
  }

  const entered = interaction.fields.getTextInputValue("phrase").trim();
  if (entered !== expected) {
    console.log(`Purge Channel: WRONG confirmation phrase entered by ${interaction.user.tag} for an all-channels purge — nothing deleted.`);
    await reportToAdminAlerts(
      interaction,
      `⚠️ ${interaction.user} attempted an **all-channels purge** with an incorrect confirmation phrase. Nothing was deleted.`
    );
    return interaction.update({ content: "Incorrect phrase — nothing was deleted.", components: [] });
  }

  await interaction.update({ content: "Purging ALL channels — this can take a long time on an old/busy server. A summary will be posted here and in the admin alerts channel.", components: [] });

  const { totalDeleted, channelsSwept, channelsSkipped, totalChannels } = await purgeAllChannels(interaction.guild, types);

  const summary =
    `Purged **${typesSummary(types)}** across ${channelsSwept}/${totalChannels} channel(s): ${totalDeleted} message${totalDeleted === 1 ? "" : "s"} deleted (by ${interaction.user}).` +
    (channelsSkipped ? ` (${channelsSkipped} channel(s) skipped — I lacked Manage Messages there.)` : "");

  console.log(`Purge Channel (ALL) run by ${interaction.user.tag}: ${summary}`);
  await interaction.editReply({ content: summary }).catch(() => {});
  await reportToAdminAlerts(interaction, summary);
}

module.exports = {
  SCOPE_ONE_BUTTON_ID,
  SCOPE_ALL_BUTTON_ID,
  CHANNEL_SELECT_ID,
  TYPES_SELECT_ID,
  CONFIRM_BUTTON_ID,
  CANCEL_BUTTON_ID,
  CONFIRM_ALL_BUTTON_ID,
  CONFIRM_ALL_MODAL_ID,
  components,
  handleScopeOne,
  handleScopeAll,
  handleChannelSelect,
  handleTypeSelect,
  handleCancel,
  handleConfirm,
  handleConfirmAllButton,
  handleConfirmAllModalSubmit,
  deleteMessages,
  botCanManage
};
