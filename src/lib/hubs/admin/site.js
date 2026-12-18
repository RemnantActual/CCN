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
const orders = require("../../orders/orders");
const siteOrder = require("../../orders/siteOrder");
const { ANNOUNCEMENT_COLORS } = require("../../embeds");

// /a -> Site (Council). Updates the public message board page; see lib/site.js.
// Flow: panel -> form, or panel -> pick a post -> form (edit) / done (remove).
const PREFIX = "ab:site:";
const NOTICE_ID = PREFIX + "notice";
const ANNOUNCE_ID = PREFIX + "announce";
const SONG_ID = PREFIX + "song";
const LORE_ID = PREFIX + "lore";
const PROJECT_ID = PREFIX + "project";
const FRONT_ID = PREFIX + "front";
const FRONT_SELECT_ID = PREFIX + "pick:front";
const RESTORE_PREFIX = PREFIX + "restore:";
const EDIT_ID = PREFIX + "edit";
const REMOVE_ID = PREFIX + "remove";
const EDIT_SELECT_ID = PREFIX + "pick:edit";
const REMOVE_SELECT_ID = PREFIX + "pick:remove";
const EDIT_SONG_SELECT_ID = PREFIX + "pick:edit-song";
const REMOVE_SONG_SELECT_ID = PREFIX + "pick:remove-song";
const EDIT_LORE_SELECT_ID = PREFIX + "pick:edit-lore";
const REMOVE_LORE_SELECT_ID = PREFIX + "pick:remove-lore";
const EDIT_PROJECT_SELECT_ID = PREFIX + "pick:edit-project";
const REMOVE_PROJECT_SELECT_ID = PREFIX + "pick:remove-project";
const NOTICE_MODAL_ID = PREFIX + "modal:notice";
const ANNOUNCE_MODAL_ID = PREFIX + "modal:announce";
const EDIT_MODAL_ID = PREFIX + "modal:edit";
const EDIT_NOTICE_MODAL_ID = PREFIX + "modal:edit-notice";
const SONG_MODAL_ID = PREFIX + "modal:song";
const EDIT_SONG_MODAL_ID = PREFIX + "modal:edit-song";
const LORE_MODAL_ID = PREFIX + "modal:lore";
const EDIT_LORE_MODAL_ID = PREFIX + "modal:edit-lore";
const PROJECT_MODAL_ID = PREFIX + "modal:project";
const EDIT_PROJECT_MODAL_ID = PREFIX + "modal:edit-project";
const MODAL_IDS = [PROJECT_MODAL_ID, EDIT_PROJECT_MODAL_ID, LORE_MODAL_ID, EDIT_LORE_MODAL_ID, NOTICE_MODAL_ID, ANNOUNCE_MODAL_ID, EDIT_MODAL_ID, EDIT_NOTICE_MODAL_ID, SONG_MODAL_ID, EDIT_SONG_MODAL_ID];

const MAX_TITLE = 200;
const MAX_BODY = 4000; // Discord's own limit for a modal text box
const MAX_CAPTION = 1000;

const SWATCHES = { none: "⚫", purple: "🟣", blue: "🔵", green: "🟢", gold: "🟡", orange: "🟠", red: "🔴", grey: "⚪" };
const LOOK_NAMES = { none: "Normal", signal: "Green camera footage", horizon: "Black and white", candle: "One lit candle", terminal: "Green console", breach: "Red alert", halo: "Gold sigil", directive: "Trial directive", token: "Spectrum token", glyph: "Glyph band" };
const STATUS_NAMES = { active: "Active", planned: "Planned", paused: "On hold", done: "Done" };
// Admins see the faction's name; the page itself never says it.
const FRONT_NAMES = { terminids: "Terminids", automatons: "Automatons", illuminate: "Illuminate" };
const STAND_DOWN = "none";
const FORMATTING = "**bold** *italic* __underline__ ~~strike~~ # heading  - list  > quote  [text](link)";

const isSiteComponent = (id) => id.startsWith(PREFIX);

function components() {
  const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  return [
    new ActionRowBuilder().addComponents(
      button(NOTICE_ID, "New notice", ButtonStyle.Primary),
      button(ANNOUNCE_ID, "New announcement", ButtonStyle.Primary),
      button(PROJECT_ID, "New project", ButtonStyle.Primary),
      button(SONG_ID, "SOTD", ButtonStyle.Primary),
      button(LORE_ID, "New lore", ButtonStyle.Primary)
    ),
    new ActionRowBuilder().addComponents(
      button(EDIT_ID, "Edit", ButtonStyle.Secondary),
      button(REMOVE_ID, "Remove", ButtonStyle.Danger),
      button(FRONT_ID, "Front", ButtonStyle.Secondary),
      new ButtonBuilder().setLabel("Open the page").setStyle(ButtonStyle.Link).setURL(site.PAGE_URL)
    )
  ];
}

// Orders get onto the page by themselves, so this only says where things stand.
function orderLine() {
  const active = orders.getActiveOrder();
  const { problem } = siteOrder.status();
  if (problem) return `⚠️ The order bar is out of date. ${problem} I'll keep trying.`;
  return active ? `Order #${active.id} is scrolling at the top. It comes down when the order ends.` : "No order is active, so the bar at the top scrolls its usual text. `/a` → Order replaces it.";
}

// The faction colours the board has from a Front post (an order's front isn't counted here).
async function frontLine() {
  try {
    const front = await site.getFront();
    return front ? `The board is in ${FRONT_NAMES[front]} colours. **Front** changes that.` : "No front is up, so the board is its usual green. **Front** sets a faction's colours.";
  } catch (err) {
    return `⚠️ Couldn't check the front. ${err.message}`;
  }
}

async function start(interaction) {
  if (!site.isConnected()) {
    return interaction.update({ content: "The website isn't connected yet. Add `SITE_GITHUB_TOKEN` to the bot's `.env` and restart it.", components: [] });
  }
  await interaction.deferUpdate(); // ack before network I/O
  return interaction.editReply({
    content: `What do you want to do on <${site.PAGE_URL}>?\nA notice is the banner at the top. Announcements are listed below it. Projects, SOTD (today's song) and lore each go on their own tab.\n${orderLine()}\n${await frontLine()}`,
    components: components()
  });
}

// The pick shows straight away; the current front is looked up first so it can be marked.
async function frontStep(interaction) {
  await interaction.deferUpdate(); // ack before network I/O
  let current;
  try {
    current = (await site.getFront()) ?? STAND_DOWN;
  } catch (err) {
    return interaction.editReply({ content: `Couldn't check the front. ${err.message}`, components: components() });
  }
  const options = [...site.FRONTS.map((f) => ({ label: FRONT_NAMES[f], value: f })), { label: "Stand down", value: STAND_DOWN, description: "The board goes back to green." }];
  return interaction.editReply({
    content: "Which faction's colours should the board wear? The page never names it. An active order with its own front wins while it runs.",
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(FRONT_SELECT_ID).addOptions(options.map((o) => ({ ...o, default: o.value === current }))))]
  });
}

async function handleFrontSelect(interaction) {
  const picked = interaction.values[0];
  const faction = picked === STAND_DOWN ? null : picked;
  await interaction.deferUpdate(); // ack before network I/O
  try {
    await site.setFront(faction);
    console.log(`Website front set to ${faction ?? "none"} by ${interaction.user.tag}`);
    return interaction.editReply({
      content: faction ? `The board is now in ${FRONT_NAMES[faction]} colours. It shows in a minute or so.` : "Stood down. The board is back to green in a minute or so.",
      components: []
    });
  } catch (err) {
    return interaction.editReply({ content: `Couldn't change the front. ${err.message}`, components: [] });
  }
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

// `ask` lists the settings the form has, in order. Discord allows 5 boxes in one form.
function form(id, heading, { withTitle = false, ask = [], isNew = false, title, body, settings = {} } = {}) {
  const input = (key, style, max, value, required = true) => {
    const field = new TextInputBuilder().setCustomId(key).setStyle(style).setMaxLength(max).setRequired(required);
    return value ? field.setValue(value) : field;
  };
  const pick = (key, options, chosen) => new StringSelectMenuBuilder().setCustomId(key).addOptions(options.map((o) => ({ ...o, default: o.value === (chosen ?? options[0].value) })));
  const boxes = {
    color: () => new LabelBuilder().setLabel("Banner color")
      .setStringSelectMenuComponent(pick("color", site.COLORS.map((c) => ({ label: c === "none" ? "No color" : c[0].toUpperCase() + c.slice(1), value: c, emoji: SWATCHES[c] })), settings.color)),
    look: () => new LabelBuilder().setLabel("Look").setDescription("Anything but Normal replaces the banner color.")
      .setStringSelectMenuComponent(pick("look", site.LOOKS.map((l) => ({ label: LOOK_NAMES[l], value: l })), settings.look)),
    status: () => new LabelBuilder().setLabel("Status").setDescription("Done ones fold away at the bottom of the tab.")
      .setStringSelectMenuComponent(pick("status", site.STATUSES.map((s) => ({ label: STATUS_NAMES[s], value: s })), settings.status)),
    date: () => new LabelBuilder().setLabel("Date shown").setDescription("Like 12/31/26. Leave it empty for the day it was posted.")
      .setTextInputComponent(input("date", TextInputStyle.Short, 10, settings.date?.slice(0, 10), false)),
    due: () => new LabelBuilder().setLabel("Due date").setDescription("Optional. Like 12/31/26.")
      .setTextInputComponent(input("due", TextInputStyle.Short, 10, settings.due?.slice(0, 10), false))
  };
  return new ModalBuilder().setCustomId(id).setTitle(heading).addLabelComponents(
    ...(withTitle ? [new LabelBuilder().setLabel("Title").setTextInputComponent(input("title", TextInputStyle.Short, MAX_TITLE, title))] : []),
    // With a title, a post can be just that.
    new LabelBuilder().setLabel("Message").setDescription(FORMATTING).setTextInputComponent(input("body", TextInputStyle.Paragraph, MAX_BODY, body, !withTitle)),
    ...ask.map((key) => boxes[key]()),
    ...(isNew ? [alsoPost()] : [])
  );
}

// Every kind of post: its form, and how to save and link to it.
const KINDS = {
  [NOTICE_MODAL_ID]: { ask: ["color"], create: (t, body, s) => site.postNotice(body, s), hash: () => "" },
  [EDIT_NOTICE_MODAL_ID]: { ask: ["color"], saved: () => "Notice", hash: () => "" },
  [ANNOUNCE_MODAL_ID]: { withTitle: true, ask: ["color", "look"], create: site.postAnnouncement, hash: (n) => `#post-${n}` },
  [EDIT_MODAL_ID]: { withTitle: true, ask: ["color", "look", "date"], saved: (t) => t, hash: (n) => `#post-${n}` },
  [LORE_MODAL_ID]: { withTitle: true, ask: [], create: site.postLore, hash: (n) => `#lore-${n}` },
  [EDIT_LORE_MODAL_ID]: { withTitle: true, ask: [], saved: (t) => `Lore: ${t}`, hash: (n) => `#lore-${n}` },
  [PROJECT_MODAL_ID]: { withTitle: true, ask: ["status", "due"], create: site.postProject, hash: (n) => `#project-${n}` },
  [EDIT_PROJECT_MODAL_ID]: { withTitle: true, ask: ["status", "due"], saved: (t) => `Project: ${t}`, hash: (n) => `#project-${n}` }
};
const newForm = (id, heading) => form(id, heading, { ...KINDS[id], isNew: true });
const editForm = (id, heading, post) => form(id, heading, { ...KINDS[id], ...post });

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
  if (interaction.customId === NOTICE_ID) return interaction.showModal(newForm(NOTICE_MODAL_ID, "New notice"));
  if (interaction.customId === ANNOUNCE_ID) return interaction.showModal(newForm(ANNOUNCE_MODAL_ID, "New announcement"));
  if (interaction.customId === PROJECT_ID) return interaction.showModal(newForm(PROJECT_MODAL_ID, "New project"));
  if (interaction.customId === SONG_ID) return interaction.showModal(songForm());
  if (interaction.customId === LORE_ID) return interaction.showModal(newForm(LORE_MODAL_ID, "New lore"));
  if (interaction.customId === FRONT_ID) return frontStep(interaction);
  if (interaction.customId.startsWith(RESTORE_PREFIX)) return handleRestore(interaction);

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
  const shown = posts.filter((p) => !p.isLore && !p.isProject).slice(0, 25);
  const shownProjects = posts.filter((p) => p.isProject).slice(0, 25);
  const shownLore = posts.filter((p) => p.isLore).slice(0, 25);
  const shownSongs = allSongs.slice(0, 25);
  setState(interaction.message.id, { sitePosts: [...shown, ...shownProjects, ...shownLore], siteSongs: shownSongs });
  const menu = (id, placeholder, options) =>
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).addOptions(options));
  const about = (p) => [p.isProject && STATUS_NAMES[p.settings.status ?? "active"], p.settings.due && `due ${p.settings.due}`, !p.isProject && !p.isLore && p.at].filter(Boolean).join(" · ");
  const postOptions = (list) => list.map((p) => ({ label: p.label.slice(0, 100) || `Post ${p.id}`, value: String(p.id), ...(about(p) && { description: about(p).slice(0, 100) }) }));
  return interaction.editReply({
    content: removing ? "What do you want to take down?" : "What do you want to edit?",
    components: [
      ...(shown.length ? [menu(removing ? REMOVE_SELECT_ID : EDIT_SELECT_ID, "Pick a post...", postOptions(shown))] : []),
      ...(shownProjects.length ? [menu(removing ? REMOVE_PROJECT_SELECT_ID : EDIT_PROJECT_SELECT_ID, "Pick a project...", postOptions(shownProjects))] : []),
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
  if (interaction.customId === FRONT_SELECT_ID) return handleFrontSelect(interaction);
  const post = getState(interaction.message.id).sitePosts?.find((p) => String(p.id) === interaction.values[0]);
  if (!post) return interaction.update({ content: "That list went stale. Pick again:", components: components() });

  if ([REMOVE_SELECT_ID, REMOVE_LORE_SELECT_ID, REMOVE_PROJECT_SELECT_ID].includes(interaction.customId)) {
    await interaction.update({ content: "Taking it down...", components: [] });
    clearState(interaction.message.id);
    try {
      await site.remove(post.id);
      console.log(`Website post ${post.id} removed by ${interaction.user.tag}`);
      return interaction.editReply({ content: `Taken down: **${post.label.slice(0, 150)}**. It'll be gone from the page in a minute or so.`, components: [undoRow(post.id)] });
    } catch (err) {
      return interaction.editReply({ content: `Couldn't take it down. ${err.message}` });
    }
  }

  if (post.body.length > MAX_BODY || post.title.length > MAX_TITLE) {
    return interaction.update({ content: "That post is too long to edit in Discord. Edit it on GitHub instead.", components: components() });
  }
  setState(interaction.message.id, { sitePost: post });
  // A notice written on GitHub can keep its text in the title; show it as the message.
  if (post.isNotice) return interaction.showModal(editForm(EDIT_NOTICE_MODAL_ID, "Edit notice", { ...post, body: post.body || post.title }));
  if (post.isLore) return interaction.showModal(editForm(EDIT_LORE_MODAL_ID, "Edit lore", post));
  if (post.isProject) return interaction.showModal(editForm(EDIT_PROJECT_MODAL_ID, "Edit project", post));
  return interaction.showModal(editForm(EDIT_MODAL_ID, "Edit announcement", post));
}

// The post's number is in the button itself, so undoing still works after a restart.
const undoRow = (id) => new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(RESTORE_PREFIX + id).setLabel("Put it back").setStyle(ButtonStyle.Secondary));
async function handleRestore(interaction) {
  const id = interaction.customId.slice(RESTORE_PREFIX.length);
  await interaction.update({ content: "Putting it back...", components: [] });
  try {
    await site.restore(id);
    console.log(`Website post ${id} restored by ${interaction.user.tag}`);
    return interaction.editReply({ content: "It's back. It'll show on the page in a minute or so." });
  } catch (err) {
    return interaction.editReply({ content: `Couldn't put it back. ${err.message}`, components: [undoRow(id)] });
  }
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
  const kind = KINDS[id];
  const title = kind.withTitle ? interaction.fields.getTextInputValue("title").trim() : "";
  const asked = kind.ask.map((key) => [key, ["date", "due"].includes(key) ? interaction.fields.getTextInputValue(key) : interaction.fields.getStringSelectValues(key)[0]]);
  const channelId = kind.create ? chosenChannel(interaction) : undefined;
  const { sitePost } = getState(interaction.message.id);

  await interaction.update({ content: "Saving...", components: [] }); // ack before network I/O
  clearState(interaction.message.id);
  try {
    if (!kind.create && !sitePost) throw new Error("The form was open too long. Start over with `/a`.");
    // Settings the form doesn't have stay as they were.
    const settings = { ...(kind.create ? {} : sitePost.settings) };
    for (const [key, value] of asked) settings[key] = ["date", "due"].includes(key) ? site.toDate(value) : value;
    const number = kind.create ? await kind.create(title, body, settings) : sitePost.id;
    if (!kind.create) await site.edit(number, { title: kind.saved(title), body, settings });
    console.log(`Website ${id.slice(PREFIX.length)} by ${interaction.user.tag}`);
    const url = site.PAGE_URL + kind.hash(number);
    const embed = new EmbedBuilder().setTitle(title || "Notice").setURL(url).setDescription(body || null).setColor(ANNOUNCEMENT_COLORS[settings.color]?.color ?? null);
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
