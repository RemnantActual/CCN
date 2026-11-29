const { ActionRowBuilder, UserSelectMenuBuilder } = require("discord.js");
const { getUserGameTags, setUserGameTags } = require("../../gameTags");
const { buildEditComponents, pageCount, pageFromId, mergePageTags } = require("../lfg/gameTags");
const { setState, getState, clearState } = require("../pendingState");

const USER_SELECT_ID = "ab:gametags:user";
// Both end in a page number -- see lfg/gameTags.js.
const EDIT_SELECT_PREFIX = "ab:gametags:edit:";
const PAGE_PREFIX = "ab:gametags:page:";
const EDIT_IDS = { selectPrefix: EDIT_SELECT_PREFIX, pagePrefix: PAGE_PREFIX };

const formatTags = (tags) => tags.map((t) => `**${t}**`).join(", ");
const lostAgent = (interaction) =>
  interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Agent to tag..."))];
}

function handleUserSelect(interaction) {
  const agent = interaction.users.first();
  setState(interaction.message.id, { agent });

  const currentTags = getUserGameTags(agent.id);
  return interaction.update({
    content:
      pageCount() > 1
        ? `Editing games for ${agent.tag} — pick every game they play. Each page saves as you go; use Prev/Next to see the rest:`
        : `Editing games for ${agent.tag} — pick every game they play (this replaces their current list):`,
    components: buildEditComponents(EDIT_IDS, currentTags)
  });
}

function handlePageButton(interaction) {
  const { agent } = getState(interaction.message.id);
  if (!agent) return lostAgent(interaction);

  const page = pageFromId(interaction.customId, PAGE_PREFIX);
  return interaction.update({ components: buildEditComponents(EDIT_IDS, getUserGameTags(agent.id), page) });
}

function handleEditSelect(interaction) {
  const { agent } = getState(interaction.message.id);
  if (!agent) return lostAgent(interaction);

  // With several pages the menu stays up for the other pages, so the agent
  // must stay in state too (pendingState's timeout cleans it up).
  const multiPage = pageCount() > 1;
  if (!multiPage) clearState(interaction.message.id);

  const page = pageFromId(interaction.customId, EDIT_SELECT_PREFIX);
  const tags = mergePageTags(getUserGameTags(agent.id), page, interaction.values);
  setUserGameTags(agent.id, tags);

  const content = tags.length > 0 ? `${agent.tag}'s games are now: ${formatTags(tags)}` : `${agent.tag} now has no games tagged.`;
  return interaction.update({ content, components: multiPage ? buildEditComponents(EDIT_IDS, tags, page) : [] });
}

const isPageButton = (id) => id.startsWith(PAGE_PREFIX);

module.exports = { USER_SELECT_ID, EDIT_SELECT_PREFIX, components, handleUserSelect, handlePageButton, handleEditSelect, isPageButton };
