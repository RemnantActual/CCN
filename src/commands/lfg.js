const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const gameTags = require("../lib/hubs/lfg/gameTags");

const MAIN_PREFIX = "lfg:main:";

// [key, label] tuples, same shape as menu.js's ACTIONS -- just two entries,
// no chunking needed.
const ACTIONS = [
  ["my-games", "My Games"],
  ["find-players", "Find Players"],
  ["surprise-me", "Surprise Me"]
];

function mainMenuComponents() {
  return [
    new ActionRowBuilder().addComponents(
      ACTIONS.map(([key, label]) => new ButtonBuilder().setCustomId(MAIN_PREFIX + key).setLabel(label).setStyle(ButtonStyle.Primary))
    )
  ];
}

module.exports = {
  data: new SlashCommandBuilder().setName("lfg").setDescription("Tag the games you play, or find who plays a game"),

  async execute(interaction) {
    await interaction.reply({ content: "Games:", components: mainMenuComponents(), flags: MessageFlags.Ephemeral });
  },

  MAIN_PREFIX,

  async handleButton(interaction) {
    const key = interaction.customId.slice(MAIN_PREFIX.length);

    // "Back to menu" (see lib/hubs/backButton.js).
    if (key === "back") return interaction.update({ content: "Games:", embeds: [], components: mainMenuComponents() });
    if (key === "my-games") return gameTags.startEdit(interaction);
    if (key === "find-players") return gameTags.startLookup(interaction);
    if (key === "surprise-me") return gameTags.surpriseMe(interaction);
  },

  // Non-main "lfg:" buttons: the Prev/Next page buttons on the game menus.
  async handleOtherButton(interaction) {
    const id = interaction.customId;

    if (id.startsWith(gameTags.EDIT_PAGE_PREFIX)) return gameTags.handleEditPage(interaction);
    if (id.startsWith(gameTags.LOOKUP_PAGE_PREFIX)) return gameTags.handleLookupPage(interaction);
  },

  async handleSelectMenu(interaction) {
    const id = interaction.customId;

    if (id.startsWith(gameTags.EDIT_SELECT_PREFIX)) return gameTags.handleEditSelect(interaction);
    if (id.startsWith(gameTags.LOOKUP_SELECT_PREFIX)) return gameTags.handleLookupSelect(interaction);
  }
};
