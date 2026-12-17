const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  StringSelectMenuBuilder,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require("discord.js");
const { requireTier } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");
const site = require("../../site");
const songs = require("../../songs");
const { ANNOUNCEMENT_COLORS } = require("../../embeds");

// /a -> Site (Council). Updates the public message board page; see lib/site.js.
// Flow: panel -> form, or panel -> pick a post -> form (edit) / done (remove).
const PREFIX = "ab:site:";
const NOTICE_ID = PREFIX + "notice";
const ANNOUNCE_ID = PREFIX + "announce";
const SONG_ID = PREFIX + "song";
const LORE_ID = PREFIX + "lore";
const EDIT_ID = PREFIX + "edit";
const REMOVE_ID = PREFIX + "remove";
const EDIT_SELECT_ID = PREFIX + "pick:edit";
const REMOVE_SELECT_ID = PREFIX + "pick:remove";
const EDIT_SONG_SELECT_ID = PREFIX + "pick:edit-song";
const REMOVE_SONG_SELECT_ID = PREFIX + "pick:remove-song";
const EDIT_LORE_SELECT_ID = PREFIX + "pick:edit-lore";
const REMOVE_LORE_SELECT_ID = PREFIX + "pick:remove-lore";
const NOTICE_MODAL_ID = PREFIX + "modal:notice";
const ANNOUNCE_MODAL_ID = PREFIX + "modal:announce";
const EDIT_MODAL_ID = PREFIX + "modal:edit";
const EDIT_NOTICE_MODAL_ID = PREFIX + "modal:edit-notice";
const SONG_MODAL_ID = PREFIX + "modal:song";
const EDIT_SONG_MODAL_ID = PREFIX + "modal:edit-song";
const LORE_MODAL_ID = PREFIX + "modal:lore";
const EDIT_LORE_MODAL_ID = PREFIX + "modal:edit-lore";
const MODAL_IDS = [LORE_MODAL_ID, EDIT_LORE_MODAL_ID, NOTICE_MODAL_ID, ANNOUNCE_MODAL_ID, EDIT_MODAL_ID, EDIT_NOTICE_MODAL_ID, SONG_MODAL_ID, EDIT_SONG_MODAL_ID];

const MAX_TITLE = 200;
const MAX_BODY = 4000; // Discord's own limit for a modal text box
const MAX_CAPTION = 1000;

const SWATCHES = { none: "⚫", purple: "🟣", blue: "🔵", green: "🟢", gold: "🟡", orange: "🟠", red: "🔴", grey: "⚪" };
const FORMATTING = "**bold** *italic* __underline__ ~~strike~~ # heading  - list  > quote  [text](link)";

const isSiteComponent = (id) => id.startsWith(PREFIX);

function components() {
  const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  return [
    new ActionRowBuilder().addComponents(
      button(NOTICE_ID, "New notice", ButtonStyle.Primary),
      button(ANNOUNCE_ID, "New announcement", ButtonStyle.Primary),
      button(SONG_ID, "SOTD", ButtonStyle.Primary),
      button(LORE_ID, "New lore", ButtonStyle.Primary)
    ),
    new ActionRowBuilder().addComponents(
      button(EDIT_ID, "Edit", ButtonStyle.Secondary),
      button(REMOVE_ID, "Remove", ButtonStyle.Danger)
    )
  ];
}

function start(interaction) {
  if (!site.isConnected()) {
    return interaction.update({ content: "The website isn't connected yet. Add `SITE_GITHUB_TOKEN` to the bot's `.env` and restart it.", components: [] });
  }
  return interaction.update({
    content: `What do you want to do on <${site.PAGE_URL}>?\nA notice is the banner at the top. Announcements are listed below it. SOTD adds today's song to the Song of the Day tab, and lore goes on the Lore tab.`,
    components: components()
  });
}

// On the forms for new things only: editing doesn't touch what was posted in Discord.
const alsoPost = () => new LabelBuilder().setLabel("Also post in Discord").setDescription("Optional. Pick a channel, or leave it empty for the website only.")
  .setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId("discord").setRequired(false).setMinValues(0).setMaxValues(1)
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement));

// Sends to the chosen channel, if any, and says how it went. Never pings anyone.
// Only called once the website has it, so a problem here is reported, not thrown.
async function postInDiscord(interaction, channelId, message) {
  if (!channelId) return "";
  try {
    const channel = await interaction.client.channels.fetch(channelId);
    await channel.send({ ...message, allowedMentions: { parse: [] } });
    return ` Also posted in <#${channelId}>.`;
  } catch (err) {
    console.warn(`Website post didn't reach Discord channel ${channelId}: ${err.message}`);
    return `\nIt didn't post in <#${channelId}> though. Check that I can see it, send messages and embed links there.`;
  }
}
const chosenChannel = (interaction) => interaction.fields.getSelectedChannels("discord")?.first()?.id;

function form(id, heading, { withTitle = false, withColor = true, isNew = false, title, body, color = "none" } = {}) {
  const input = (key, style, max, value) => {
    const field = new TextInputBuilder().setCustomId(key).setStyle(style).setMaxLength(max).setRequired(true);
    return value ? field.setValue(value) : field;
  };
  const colors = new StringSelectMenuBuilder().setCustomId("color").addOptions(
    site.COLORS.map((c) => ({ label: c === "none" ? "No color" : c[0].toUpperCase() + c.slice(1), value: c, emoji: SWATCHES[c], default: c === color }))
  );
  return new ModalBuilder().setCustomId(id).setTitle(heading).addLabelComponents(
    ...(withTitle ? [new LabelBuilder().setLabel("Title").setTextInputComponent(input("title", TextInputStyle.Short, MAX_TITLE, title))] : []),
    new LabelBuilder().setLabel("Message").setDescription(FORMATTING).setTextInputComponent(input("body", TextInputStyle.Paragraph, MAX_BODY, body)),
    ...(withColor ? [new LabelBuilder().setLabel("Banner color").setStringSelectMenuComponent(colors)] : []),
    ...(isNew ? [alsoPost()] : [])
  );
}

// With a song, the form edits it; without, it adds today's.
function songForm(song) {
  const field = (key, label, { style = TextInputStyle.Short, max = MAX_TITLE, required = true, value, hint } = {}) => {
    const box = new TextInputBuilder().setCustomId(key).setStyle(style).setMaxLength(max).setRequired(required);
    if (value) box.setValue(value);
    const row = new LabelBuilder().setLabel(label).setTextInputComponent(box);
    return hint ? row.setDescription(hint) : row;
  };
  return new ModalBuilder().setCustomId(song ? EDIT_SONG_MODAL_ID : SONG_MODAL_ID).setTitle(song ? "Edit song" : "Song of the Day").addLabelComponents(
    // A song whose video is gone has no link, and can be edited without one.
    field("link", "YouTube link", { required: !song || Boolean(song.video), value: song && songs.linkOf(song), hint: song ? undefined : "The title, artist and art are filled in from this." }),
    ...(song ? [field("title", "Title", { value: song.title }), field("artist", "Artist", { value: song.artist })] : []),
    field("caption", "Caption", { style: TextInputStyle.Paragraph, max: MAX_CAPTION, required: false, value: song?.caption }),
    ...(song ? [] : [alsoPost()])
  );
}

async function handleButton(interaction) {
  const tier = await requireTier(interaction, "council");
  if (!tier) return;
  if (interaction.customId === NOTICE_ID) return interaction.showModal(form(NOTICE_MODAL_ID, "New notice", { isNew: true }));
  if (interaction.customId === ANNOUNCE_ID) return interaction.showModal(form(ANNOUNCE_MODAL_ID, "New announcement", { withTitle: true, isNew: true }));
  if (interaction.customId === SONG_ID) return interaction.showModal(songForm());
  if (interaction.customId === LORE_ID) return interaction.showModal(form(LORE_MODAL_ID, "New lore", { withTitle: true, withColor: false, isNew: true }));

  const removing = interaction.customId === REMOVE_ID;
  await interaction.deferUpdate(); // ack before network I/O
  let posts, allSongs;
  try {
    [posts, allSongs] = await Promise.all([site.list(), songs.list()]);
  } catch (err) {
    return interaction.editReply({ content: `Couldn't load what's on the page. ${err.message}`, components: components() });
  }
  if (!posts.length && !allSongs.length) return interaction.editReply({ content: "There's nothing on the page yet.", components: components() });

  // Kept with the message so picking one can open its form straight away.
  // 25 is Discord's cap for one menu; newest first.
  const shown = posts.filter((p) => !p.isLore).slice(0, 25);
  const shownLore = posts.filter((p) => p.isLore).slice(0, 25);
  const shownSongs = allSongs.slice(0, 25);
  setState(interaction.message.id, { sitePosts: [...shown, ...shownLore], siteSongs: shownSongs });
  const menu = (id, placeholder, options) =>
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).addOptions(options));
  const postOptions = (list) => list.map((p) => ({ label: p.label.slice(0, 100) || `Post ${p.id}`, value: String(p.id) }));
  return interaction.editReply({
    content: removing ? "What do you want to take down?" : "What do you want to edit?",
    components: [
      ...(shown.length ? [menu(removing ? REMOVE_SELECT_ID : EDIT_SELECT_ID, "Pick a post...", postOptions(shown))] : []),
      ...(shownLore.length ? [menu(removing ? REMOVE_LORE_SELECT_ID : EDIT_LORE_SELECT_ID, "Pick a lore entry...", postOptions(shownLore))] : []),
      ...(shownSongs.length ? [menu(removing ? REMOVE_SONG_SELECT_ID : EDIT_SONG_SELECT_ID, "Pick a recent song...",
        shownSongs.map((s) => ({ label: s.title.slice(0, 100), description: `${s.date} · ${s.artist}`.slice(0, 100), value: s.id })))] : [])
    ]
  });
}

async function handleSelect(interaction) {
  const tier = await requireTier(interaction, "council");
  if (!tier) return;
  if ([EDIT_SONG_SELECT_ID, REMOVE_SONG_SELECT_ID].includes(interaction.customId)) return handleSongSelect(interaction);
  const post = getState(interaction.message.id).sitePosts?.find((p) => String(p.id) === interaction.values[0]);
  if (!post) return interaction.update({ content: "That list went stale. Pick again:", components: components() });

  if ([REMOVE_SELECT_ID, REMOVE_LORE_SELECT_ID].includes(interaction.customId)) {
    await interaction.update({ content: "Taking it down...", components: [] });
    clearState(interaction.message.id);
    try {
      await site.remove(post.id);
      console.log(`Website post ${post.id} removed by ${interaction.user.tag}`);
      return interaction.editReply({ content: `Taken down: **${post.label.slice(0, 150)}**. It'll be gone from the page in a minute or so.` });
    } catch (err) {
      return interaction.editReply({ content: `Couldn't take it down. ${err.message}` });
    }
  }

  if (post.body.length > MAX_BODY || post.title.length > MAX_TITLE) {
    return interaction.update({ content: "That post is too long to edit in Discord. Edit it on GitHub instead.", components: components() });
  }
  setState(interaction.message.id, { sitePostId: post.id });
  // A notice written on GitHub can keep its text in the title; show it as the message.
  if (post.isNotice) return interaction.showModal(form(EDIT_NOTICE_MODAL_ID, "Edit notice", { body: post.body || post.title, color: post.color }));
  if (post.isLore) return interaction.showModal(form(EDIT_LORE_MODAL_ID, "Edit lore", { withTitle: true, withColor: false, title: post.title, body: post.body }));
  return interaction.showModal(form(EDIT_MODAL_ID, "Edit announcement", { withTitle: true, title: post.title, body: post.body, color: post.color }));
}

async function handleSongSelect(interaction) {
  const song = getState(interaction.message.id).siteSongs?.find((s) => s.id === interaction.values[0]);
  if (!song) return interaction.update({ content: "That list went stale. Pick again:", components: components() });
  if (interaction.customId === EDIT_SONG_SELECT_ID) {
    setState(interaction.message.id, { siteSong: song });
    return interaction.showModal(songForm(song));
  }
  await interaction.update({ content: "Taking it down...", components: [] });
  clearState(interaction.message.id);
  try {
    await songs.remove(song);
    console.log(`Website song removed by ${interaction.user.tag}: ${song.title}`);
    return interaction.editReply({ content: `Taken down: **${song.title}**. It'll be gone from the page in a minute or so.` });
  } catch (err) {
    return interaction.editReply({ content: `Couldn't take it down. ${err.message}` });
  }
}

async function handleSongModal(interaction) {
  const editing = interaction.customId === EDIT_SONG_MODAL_ID;
  const read = (key) => interaction.fields.getTextInputValue(key).trim();
  const link = read("link"), caption = read("caption");
  const channelId = editing ? undefined : chosenChannel(interaction);
  const { siteSong } = getState(interaction.message.id);

  await interaction.update({ content: "Saving...", components: [] }); // ack before network I/O
  clearState(interaction.message.id);
  try {
    if (editing && !siteSong) throw new Error("The form was open too long. Start over with `/a`.");
    const song = editing
      ? await songs.edit(siteSong, { link, caption, title: read("title"), artist: read("artist") })
      : await songs.add(link, caption, interaction.id);
    console.log(`Website song ${editing ? "edited" : "added"} by ${interaction.user.tag}: ${song.title}`);
    const note = await postInDiscord(interaction, channelId, { content: ["**Song of the Day**", caption, songs.linkOf(song)].filter(Boolean).join("\n") });
    return interaction.editReply({ content: `Done: **${song.title}** by ${song.artist}. It'll show on <${site.PAGE_URL}#songs> in a minute or so.${note}` });
  } catch (err) {
    return interaction.editReply({
      content: `That didn't go through. ${err.message}\nWhat you typed is attached.`,
      files: [{ attachment: Buffer.from(`${link}\n\n${caption}`), name: "song.txt" }]
    });
  }
}

async function handleModal(interaction) {
  const tier = await requireTier(interaction, "council");
  if (!tier) return;
  if ([SONG_MODAL_ID, EDIT_SONG_MODAL_ID].includes(interaction.customId)) return handleSongModal(interaction);
  const id = interaction.customId;
  const body = interaction.fields.getTextInputValue("body").trim();
  const isNotice = [NOTICE_MODAL_ID, EDIT_NOTICE_MODAL_ID].includes(id), isLore = [LORE_MODAL_ID, EDIT_LORE_MODAL_ID].includes(id);
  const title = !isNotice ? interaction.fields.getTextInputValue("title").trim() : "";
  const [color] = isLore ? ["none"] : interaction.fields.getStringSelectValues("color");
  const channelId = [NOTICE_MODAL_ID, ANNOUNCE_MODAL_ID, LORE_MODAL_ID].includes(id) ? chosenChannel(interaction) : undefined;
  const { sitePostId } = getState(interaction.message.id);

  await interaction.update({ content: "Saving...", components: [] }); // ack before network I/O
  clearState(interaction.message.id);
  try {
    let number = sitePostId;
    if (id === NOTICE_MODAL_ID) number = await site.postNotice(body, color);
    else if (id === ANNOUNCE_MODAL_ID) number = await site.postAnnouncement(title, body, color);
    else if (id === LORE_MODAL_ID) number = await site.postLore(title, body);
    else if (!sitePostId) throw new Error("The form was open too long. Start over with `/a`.");
    else await site.edit(sitePostId, { title: isNotice ? "Notice" : isLore ? `Lore: ${title}` : title, body, color });
    console.log(`Website ${id.slice(PREFIX.length)} by ${interaction.user.tag}`);
    const url = site.PAGE_URL + (isLore ? `#lore-${number}` : isNotice ? "" : `#post-${number}`);
    const embed = new EmbedBuilder().setTitle(title || "Notice").setURL(url).setDescription(body).setColor(ANNOUNCEMENT_COLORS[color]?.color ?? null);
    const note = await postInDiscord(interaction, channelId, { embeds: [embed] });
    return interaction.editReply({ content: `Done. It'll show on <${url}> in a minute or so.${note}` });
  } catch (err) {
    // Hand the text back so a failed post doesn't lose what was written.
    return interaction.editReply({
      content: `That didn't go through. ${err.message}\nYour text is attached.`,
      files: [{ attachment: Buffer.from(title ? `${title}\n\n${body}` : body), name: "post.txt" }]
    });
  }
}

module.exports = { MODAL_IDS, isSiteComponent, start, handleButton, handleSelect, handleModal };
