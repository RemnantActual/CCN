const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require("discord.js");
const { requireTier } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");
const site = require("../../site");

// /a -> Site (Council). Updates the public message board page; see lib/site.js.
// Flow: panel -> form, or panel -> pick a post -> form (edit) / done (remove).
const PREFIX = "ab:site:";
const NOTICE_ID = PREFIX + "notice";
const ANNOUNCE_ID = PREFIX + "announce";
const EDIT_ID = PREFIX + "edit";
const REMOVE_ID = PREFIX + "remove";
const EDIT_SELECT_ID = PREFIX + "pick:edit";
const REMOVE_SELECT_ID = PREFIX + "pick:remove";
const NOTICE_MODAL_ID = PREFIX + "modal:notice";
const ANNOUNCE_MODAL_ID = PREFIX + "modal:announce";
const EDIT_MODAL_ID = PREFIX + "modal:edit";
const EDIT_NOTICE_MODAL_ID = PREFIX + "modal:edit-notice";
const MODAL_IDS = [NOTICE_MODAL_ID, ANNOUNCE_MODAL_ID, EDIT_MODAL_ID, EDIT_NOTICE_MODAL_ID];

const MAX_TITLE = 200;
const MAX_BODY = 4000; // Discord's own limit for a modal text box

const SWATCHES = { none: "⚫", purple: "🟣", blue: "🔵", green: "🟢", gold: "🟡", orange: "🟠", red: "🔴", grey: "⚪" };
const FORMATTING = "**bold** *italic* __underline__ ~~strike~~ # heading  - list  > quote  [text](link)";

const isSiteComponent = (id) => id.startsWith(PREFIX);

function components() {
  const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  return [
    new ActionRowBuilder().addComponents(
      button(NOTICE_ID, "New notice", ButtonStyle.Primary),
      button(ANNOUNCE_ID, "New announcement", ButtonStyle.Primary),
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
    content: `What do you want to do on <${site.PAGE_URL}>?\nA notice is the banner at the top. Announcements are listed below it.`,
    components: components()
  });
}

function form(id, heading, { withTitle = false, title, body, color = "none" } = {}) {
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
    new LabelBuilder().setLabel("Banner color").setStringSelectMenuComponent(colors)
  );
}

async function handleButton(interaction) {
  const tier = await requireTier(interaction, "council");
  if (!tier) return;
  if (interaction.customId === NOTICE_ID) return interaction.showModal(form(NOTICE_MODAL_ID, "New notice"));
  if (interaction.customId === ANNOUNCE_ID) return interaction.showModal(form(ANNOUNCE_MODAL_ID, "New announcement", { withTitle: true }));

  const removing = interaction.customId === REMOVE_ID;
  await interaction.deferUpdate(); // ack before network I/O
  let posts;
  try {
    posts = await site.list();
  } catch (err) {
    return interaction.editReply({ content: `Couldn't load the posts. ${err.message}`, components: components() });
  }
  if (!posts.length) return interaction.editReply({ content: "There's nothing on the page yet.", components: components() });

  // Kept with the message so picking one can open its form straight away.
  const shown = posts.slice(0, 25); // Discord's cap for one menu, newest first
  setState(interaction.message.id, { sitePosts: shown });
  return interaction.editReply({
    content: removing ? "Which post do you want to take down?" : "Which post do you want to edit?",
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(removing ? REMOVE_SELECT_ID : EDIT_SELECT_ID)
          .setPlaceholder("Pick a post...")
          .addOptions(shown.map((p) => ({ label: p.label.slice(0, 100) || `Post ${p.id}`, value: String(p.id) })))
      )
    ]
  });
}

async function handleSelect(interaction) {
  const tier = await requireTier(interaction, "council");
  if (!tier) return;
  const post = getState(interaction.message.id).sitePosts?.find((p) => String(p.id) === interaction.values[0]);
  if (!post) return interaction.update({ content: "That list went stale. Pick again:", components: components() });

  if (interaction.customId === REMOVE_SELECT_ID) {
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
  return interaction.showModal(form(EDIT_MODAL_ID, "Edit announcement", { withTitle: true, title: post.title, body: post.body, color: post.color }));
}

async function handleModal(interaction) {
  const tier = await requireTier(interaction, "council");
  if (!tier) return;
  const id = interaction.customId;
  const body = interaction.fields.getTextInputValue("body").trim();
  const title = [ANNOUNCE_MODAL_ID, EDIT_MODAL_ID].includes(id) ? interaction.fields.getTextInputValue("title").trim() : "";
  const [color] = interaction.fields.getStringSelectValues("color");
  const { sitePostId } = getState(interaction.message.id);

  await interaction.update({ content: "Saving...", components: [] }); // ack before network I/O
  clearState(interaction.message.id);
  try {
    if (id === NOTICE_MODAL_ID) await site.postNotice(body, color);
    else if (id === ANNOUNCE_MODAL_ID) await site.postAnnouncement(title, body, color);
    else if (!sitePostId) throw new Error("The form was open too long. Start over with `/a`.");
    else await site.edit(sitePostId, { title: id === EDIT_NOTICE_MODAL_ID ? "Notice" : title, body, color });
    console.log(`Website ${id.slice(PREFIX.length)} by ${interaction.user.tag}`);
    return interaction.editReply({ content: `Done. It'll show on <${site.PAGE_URL}> in a minute or so.` });
  } catch (err) {
    // Hand the text back so a failed post doesn't lose what was written.
    return interaction.editReply({
      content: `That didn't go through. ${err.message}\nYour text is attached.`,
      files: [{ attachment: Buffer.from(title ? `${title}\n\n${body}` : body), name: "post.txt" }]
    });
  }
}

module.exports = { MODAL_IDS, isSiteComponent, start, handleButton, handleSelect, handleModal };
