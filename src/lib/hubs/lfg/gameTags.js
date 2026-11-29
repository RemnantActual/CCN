const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { getUserGameTags, setUserGameTags } = require("../../gameTags");

// Select ids and page-button ids all end in a page number, e.g. "lfg:edit:1".
const EDIT_SELECT_PREFIX = "lfg:edit:";
const EDIT_PAGE_PREFIX = "lfg:editpage:";
const LOOKUP_SELECT_PREFIX = "lfg:lookup:";
const LOOKUP_PAGE_PREFIX = "lfg:lookuppage:";

// Discord caps a select menu at 25 options, so past that the tag list is
// split into pages with Prev/Next buttons.
const PAGE_SIZE = 25;

const pageCount = () => Math.max(1, Math.ceil(config.gameTags.length / PAGE_SIZE));
const pageTags = (page) => config.gameTags.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
const clampPage = (page) => Math.min(Math.max(Number(page) || 0, 0), pageCount() - 1);
const pageFromId = (customId, prefix) => clampPage(customId.slice(prefix.length));
const pageSuffix = (page) => (pageCount() > 1 ? ` (page ${page + 1}/${pageCount()})` : "");

// Empty when everything fits on one page.
function pageNavRows(pagePrefix, page) {
  if (pageCount() === 1) return [];
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(pagePrefix + (page - 1)).setLabel("◀ Prev").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(pagePrefix + (page + 1)).setLabel("Next ▶").setStyle(ButtonStyle.Secondary).setDisabled(page === pageCount() - 1)
    )
  ];
}

// A page's select only sees its own 25 tags, so its values replace just that
// page's slice of the saved list; picks on other pages are kept. Tags no
// longer in config.gameTags are dropped, same as the old full replace did.
function mergePageTags(currentTags, page, pageValues) {
  const onPage = new Set(pageTags(page));
  const kept = currentTags.filter((tag) => config.gameTags.includes(tag) && !onPage.has(tag));
  return [...kept, ...pageValues];
}

// Shared with src/lib/hubs/admin/gameTags.js -- the admin "Game Tags" action
// edits someone else's tags with this exact same multi-select, just under
// its own id prefixes, so the options/default-flagging logic lives here once.
function buildEditComponents({ selectPrefix, pagePrefix }, currentTags, page = 0) {
  const current = new Set(currentTags);
  const tags = pageTags(page);
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(selectPrefix + page)
        .setPlaceholder("Select every game..." + pageSuffix(page))
        .setMinValues(0)
        .setMaxValues(tags.length)
        .addOptions(tags.map((tag) => ({ label: tag.slice(0, 100), value: tag, default: current.has(tag) })))
    ),
    ...pageNavRows(pagePrefix, page)
  ];
}

const EDIT_IDS = { selectPrefix: EDIT_SELECT_PREFIX, pagePrefix: EDIT_PAGE_PREFIX };

function lookupComponents(page = 0) {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(LOOKUP_SELECT_PREFIX + page)
        .setPlaceholder("Which game?" + pageSuffix(page))
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(pageTags(page).map((tag) => ({ label: tag.slice(0, 100), value: tag })))
    ),
    ...pageNavRows(LOOKUP_PAGE_PREFIX, page)
  ];
}

const formatTags = (tags) => tags.map((t) => `**${t}**`).join(", ");

async function startEdit(interaction) {
  const currentTags = getUserGameTags(interaction.user.id);
  return interaction.update({
    content: pageCount() > 1
      ? "Pick every game you play. Each page saves as you go; use Prev/Next to see the rest:"
      : "Pick every game you play (this replaces your current list):",
    components: buildEditComponents(EDIT_IDS, currentTags)
  });
}

async function handleEditPage(interaction) {
  const page = pageFromId(interaction.customId, EDIT_PAGE_PREFIX);
  return interaction.update({ components: buildEditComponents(EDIT_IDS, getUserGameTags(interaction.user.id), page) });
}

async function handleEditSelect(interaction) {
  const page = pageFromId(interaction.customId, EDIT_SELECT_PREFIX);
  const tags = mergePageTags(getUserGameTags(interaction.user.id), page, interaction.values);
  setUserGameTags(interaction.user.id, tags);

  const content = tags.length > 0 ? `Your games are now: ${formatTags(tags)}` : "You have no games tagged.";
  // With several pages, stay on the menu so the other pages can still be edited.
  return interaction.update({ content, components: pageCount() > 1 ? buildEditComponents(EDIT_IDS, tags, page) : [] });
}

async function startLookup(interaction) {
  return interaction.update({ content: "Which game do you want to find players for?", components: lookupComponents() });
}

async function handleLookupPage(interaction) {
  return interaction.update({ components: lookupComponents(pageFromId(interaction.customId, LOOKUP_PAGE_PREFIX)) });
}

async function handleLookupSelect(interaction) {
  const tag = interaction.values[0];

  const rows = db.prepare("SELECT discord_id, game_tags FROM users WHERE game_tags != '[]'").all();
  const playerIds = rows.filter((row) => JSON.parse(row.game_tags).includes(tag)).map((row) => row.discord_id);

  const content =
    playerIds.length > 0
      ? `**${tag}** — tagged by: ${playerIds.map((id) => `<@${id}>`).join(", ")}`
      : `Nobody has tagged themselves with **${tag}** yet.`;

  return interaction.update({ content, components: [] });
}

// Picks one of the invoker's own tagged games at random -- a personal result,
// so it stays as an update to the ephemeral launcher rather than a public
// followUp (contrast menu/random.js, which is meant to be shared).
async function surpriseMe(interaction) {
  const tags = getUserGameTags(interaction.user.id);

  const content =
    tags.length > 0
      ? `🎲 **${tags[Math.floor(Math.random() * tags.length)]}**`
      : "You haven't tagged any games yet — pick My Games first.";

  return interaction.update({ content, components: [] });
}

module.exports = {
  EDIT_SELECT_PREFIX,
  EDIT_PAGE_PREFIX,
  LOOKUP_SELECT_PREFIX,
  LOOKUP_PAGE_PREFIX,
  pageCount,
  pageFromId,
  mergePageTags,
  buildEditComponents,
  startEdit,
  handleEditPage,
  handleEditSelect,
  startLookup,
  handleLookupPage,
  handleLookupSelect,
  surpriseMe
};
