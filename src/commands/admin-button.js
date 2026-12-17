const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ApplicationIntegrationType,
  InteractionContextType
} = require("discord.js");
const { requireTier, isCouncil } = require("../lib/permissions");
const { setState, getState, clearState } = require("../lib/hubs/pendingState");
const { isBack } = require("../lib/hubs/backButton");

const checkins = require("../lib/hubs/admin/checkins");
const checkinInterval = require("../lib/hubs/admin/checkinInterval");
const councilContact = require("../lib/hubs/admin/councilContact");
const meetup = require("../lib/hubs/admin/meetup");
const poke = require("../lib/hubs/admin/poke");
const rank = require("../lib/hubs/admin/rank");
const purgeDms = require("../lib/hubs/admin/purgeDms");
const purgeChannel = require("../lib/hubs/admin/purgeChannel");
const vetting = require("../lib/hubs/admin/vetting");
const echo = require("../lib/hubs/admin/echo");
const warn = require("../lib/hubs/admin/warn");
const announce = require("../lib/hubs/admin/announce");
const gameTagsAdmin = require("../lib/hubs/admin/gameTags");
const osintUsername = require("../lib/hubs/admin/osintUsername");
const encryption = require("../lib/hubs/admin/encryption");
const order = require("../lib/hubs/admin/order");
const tokensAdmin = require("../lib/hubs/admin/tokens");
const cyberwareAdmin = require("../lib/hubs/admin/cyberware");
const questAdmin = require("../lib/hubs/admin/quest");
const uploadsAdmin = require("../lib/hubs/admin/uploads");
const siteAdmin = require("../lib/hubs/admin/site");
const { getActiveOrder } = require("../lib/orders/orders");

const MAIN_PREFIX = "ab:main:";

// Opens a flow by swapping the menu for a prompt plus that module's picker.
const prompt = (content, mod) => (interaction) => interaction.update({ content, components: mod.components() });

// Same layout as /m: one action row per category, one button colour per row,
// legend in the message text. Discord caps a message at 5 rows of 5 buttons.
// Actions are [key, label, module, minimum tier, open]; Council-only actions
// are hidden from Trusted Few, and a category left empty is dropped.
const CATEGORIES = [
  {
    name: "Users",
    emoji: "🟦",
    style: ButtonStyle.Primary,
    actions: [
      // History, interval and poke for one agent, or the overview -- one button.
      ["checkins", "Checkins", checkins, "trustedFew", prompt("Pick an agent (history, interval, poke), or show the overview:", checkins)],
      // Promote and demote in one: shows everyone's rank, then pick an agent.
      ["rank", "Rank", rank, "trustedFew", (i) => rank.start(i)],
      ["vetting", "Vetting", vetting, "trustedFew", (i) => vetting.start(i)],
      ["meetup", "Meetup", meetup, "trustedFew", prompt("Who is this meetup for?", meetup)],
      ["game-tags", "Game Tags", gameTagsAdmin, "trustedFew", prompt("Whose games do you want to edit?", gameTagsAdmin)]
    ]
  },
  {
    name: "Economy",
    emoji: "🟩",
    style: ButtonStyle.Success,
    actions: [
      ["tokens", "Tokens", tokensAdmin, "trustedFew", prompt("Whose tokens do you want to change?", tokensAdmin)],
      ["cyberware", "Cyberware", cyberwareAdmin, "trustedFew", prompt("Whose cyberware do you want to view?", cyberwareAdmin)],
      // Label reads "Order (active)" while an order is running.
      ["order", "Order", order, "trustedFew", (i) => order.start(i)],
      ["quests", "Quests", questAdmin, "trustedFew", (i) => questAdmin.start(i)]
    ]
  },
  {
    name: "Comms",
    emoji: "⬛",
    style: ButtonStyle.Secondary,
    actions: [
      ["council-contact", "Council Contact", councilContact, "council", prompt("Who do you want to contact?", councilContact)],
      ["echo", "Echo", echo, "council", prompt("Pick a channel to echo into:", echo)],
      ["announce", "Announcement", announce, "council", prompt("Pick a channel to announce into:", announce)],
      ["osint-username", "OSINT: Username", osintUsername, "council", (i) => osintUsername.showModal(i)],
      ["uploads", "YouTube Uploads", uploadsAdmin, "council", (i) => uploadsAdmin.start(i)]
    ]
  },
  {
    name: "Moderation",
    emoji: "🟥",
    style: ButtonStyle.Danger,
    actions: [
      ["warn", "Warn", warn, "trustedFew", prompt("Who do you want to warn?", warn)],
      ["purge-dms", "Purge DMs", purgeDms, "council", prompt("Purge scope:", purgeDms)],
      ["purge-channel", "Purge Channel", purgeChannel, "council", prompt("Purge scope:", purgeChannel)],
      // Toggle: label reads Enable/Disable for the current channel.
      ["encryption", "Encryption", encryption, "trustedFew", (i) => encryption.handleToggle(i)]
    ]
  },
  {
    // Its own row because Comms is already at Discord's five buttons.
    name: "Website",
    emoji: "⬛",
    style: ButtonStyle.Secondary,
    actions: [["site", "Site", siteAdmin, "council", (i) => siteAdmin.start(i)]]
  }
];

const ACTIONS = CATEGORIES.flatMap((c) => c.actions);

// /a is registered globally, so it also runs in other servers the bot is in.
// Only these actions work outside Remnant Division: they act on the current
// server, channel or DM alone. Everything else relies on Remnant Division's
// roles, channels or members and is hidden (and refused) elsewhere.
const PORTABLE = new Set(["echo", "announce", "osint-username", "warn", "purge-dms", "purge-channel", "encryption"]);
const REMNANT_ONLY_MESSAGE = "This only works in Remnant Division.";

const inRemnant = (interaction) => interaction.guildId === process.env.GUILD_ID;

const allowedFor = (invokerIsCouncil, inRemnantDivision) => ([key, , , minTier]) =>
  (minTier === "trustedFew" || invokerIsCouncil) && (inRemnantDivision || PORTABLE.has(key));

// Legend lists only the categories this invoker actually sees.
function menuContent(invokerIsCouncil, inRemnantDivision = true) {
  const visible = CATEGORIES.filter((c) => c.actions.some(allowedFor(invokerIsCouncil, inRemnantDivision)));
  return `Pick an action:\n${visible.map((c) => `${c.emoji} ${c.name}`).join(" · ")}`;
}

function mainMenuComponents(invokerIsCouncil, channelId, inRemnantDivision = true) {
  const labels = {
    encryption: encryption.isActive(channelId) ? "Disable Encryption" : "Enable Encryption",
    order: getActiveOrder() ? "Order (active)" : "Order"
  };
  return CATEGORIES.map(({ style, actions }) =>
    actions
      .filter(allowedFor(invokerIsCouncil, inRemnantDivision))
      .map(([key, label]) => new ButtonBuilder().setCustomId(MAIN_PREFIX + key).setLabel(labels[key] ?? label).setStyle(style))
  )
    .filter((buttons) => buttons.length)
    .map((buttons) => new ActionRowBuilder().addComponents(buttons));
}

// "Back to menu" (see lib/hubs/backButton.js): drops whatever the abandoned
// flow left in pendingState, keeping only the launcher's own /a image.
async function backToMain(interaction) {
  const tier = await requireTier(interaction, "trustedFew");
  if (!tier) return;
  const { image } = getState(interaction.message.id);
  clearState(interaction.message.id);
  if (image) setState(interaction.message.id, { image });
  return interaction.update({
    content: menuContent(isCouncil(interaction.member), inRemnant(interaction)),
    embeds: [],
    attachments: [],
    components: mainMenuComponents(isCouncil(interaction.member), interaction.channelId, inRemnant(interaction))
  });
}

module.exports = {
  // Registered globally (see deploy-commands.js) so it works in other servers
  // the bot is in; servers only, never DMs.
  global: true,
  data: new SlashCommandBuilder()
    .setName("a")
    .setDescription("[Trusted Few+] Admin actions, via buttons instead of separate commands")
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild)
    .addAttachmentOption((opt) =>
      opt.setName("image").setDescription("Optional image (only used if you pick Council Contact)").setRequired(false)
    ),

  async execute(interaction) {
    const tier = await requireTier(interaction, "trustedFew");
    if (!tier) return;

    const image = interaction.options.getAttachment("image");

    await interaction.reply({
      content: menuContent(isCouncil(interaction.member), inRemnant(interaction)),
      components: mainMenuComponents(isCouncil(interaction.member), interaction.channelId, inRemnant(interaction)),
      flags: MessageFlags.Ephemeral
    });

    if (image) {
      const message = await interaction.fetchReply();
      setState(message.id, { image });
    }
  },

  MAIN_PREFIX,
  mainMenuComponents,

  // Every action re-checks the invoker's live tier here too, not just at the
  // top-level command — the button list is a UI convenience, not the
  // authority, same principle as every other admin command in this bot.
  async handleButton(interaction) {
    if (isBack(interaction.customId, MAIN_PREFIX)) return backToMain(interaction);
    const key = interaction.customId.slice(MAIN_PREFIX.length);
    const action = ACTIONS.find(([k]) => k === key);
    if (!action) return;

    const [, , , minTier, open] = action;
    const tier = await requireTier(interaction, minTier);
    if (!tier) return;
    if (!inRemnant(interaction) && !PORTABLE.has(key)) {
      return interaction.reply({ content: REMNANT_ONLY_MESSAGE, flags: MessageFlags.Ephemeral });
    }

    return open(interaction);
  },

  async handleSelectMenu(interaction) {
    const id = interaction.customId;

    if (id === checkins.USER_SELECT_ID) return checkins.handleUserSelect(interaction);
    if (id === councilContact.USER_SELECT_ID) {
      const { image } = getState(interaction.message.id);
      return councilContact.handleUserSelect(interaction, image);
    }
    if (id === meetup.USER_SELECT_ID) return meetup.handleUserSelect(interaction);
    if (id === rank.USER_SELECT_ID) return rank.handleUserSelect(interaction);
    if (id === rank.TIER_SELECT_ID) return rank.handleTierSelect(interaction);
    if (id === warn.USER_SELECT_ID) return warn.handleUserSelect(interaction);
    if (id === purgeDms.USER_SELECT_ID) return purgeDms.handleUserSelect(interaction);
    if (id === purgeChannel.CHANNEL_SELECT_ID) return purgeChannel.handleChannelSelect(interaction);
    if (id === purgeChannel.TYPES_SELECT_ID) return purgeChannel.handleTypeSelect(interaction);
    if (id === echo.CHANNEL_SELECT_ID) return echo.handleChannelSelect(interaction);
    if (id === announce.CHANNEL_SELECT_ID) return announce.handleChannelSelect(interaction);
    if (id === announce.COLOR_SELECT_ID) return announce.handleColorSelect(interaction);
    if (id === vetting.USER_SELECT_ID) return vetting.handleUserSelect(interaction);
    if (id === vetting.ITEM_SELECT_ID) return vetting.handleItemSelect(interaction);
    if (id.startsWith(vetting.ROSTER_SELECT_PREFIX)) return vetting.handleRosterSelect(interaction);
    if (id === gameTagsAdmin.USER_SELECT_ID) return gameTagsAdmin.handleUserSelect(interaction);
    if (id.startsWith(gameTagsAdmin.EDIT_SELECT_PREFIX)) return gameTagsAdmin.handleEditSelect(interaction);
    if (id === tokensAdmin.USER_SELECT_ID) return tokensAdmin.handleUserSelect(interaction);
    if (id === cyberwareAdmin.USER_SELECT_ID) return cyberwareAdmin.handleUserSelect(interaction);
    if (cyberwareAdmin.isApplySelect(id)) return cyberwareAdmin.handleApplySelect(interaction);
    if (order.isOrderComponent(id)) return order.handleSelect(interaction);
    if (questAdmin.isQuestComponent(id)) return questAdmin.handleSelect(interaction);
    if (uploadsAdmin.isUploadsComponent(id)) return uploadsAdmin.handleSelect(interaction);
    if (siteAdmin.isSiteComponent(id)) return siteAdmin.handleSelect(interaction);
  },

  async handleOtherButton(interaction) {
    const id = interaction.customId;

    if (id === checkins.OVERVIEW_BUTTON_ID) return checkins.handleOverviewButton(interaction);
    if (id.startsWith(checkins.POKE_BUTTON_ID)) return checkins.handlePokeButton(interaction);
    if (id === checkins.DONE_BUTTON_ID) return checkins.handleDoneButton(interaction);
    if (id === checkins.INTERVAL_BUTTON_ID || id === checkins.POKE_ONE_BUTTON_ID) return checkins.handleAgentAction(interaction);
    if (id === purgeDms.SCOPE_ALL_BUTTON_ID) return purgeDms.handleScopeAll(interaction);
    if (id === purgeDms.SCOPE_ONE_BUTTON_ID) return purgeDms.handleScopeOnePrompt(interaction);
    if (id === purgeDms.CONFIRM_BUTTON_ID) return purgeDms.handleConfirm(interaction);
    if (id === purgeDms.CANCEL_BUTTON_ID) return purgeDms.handleCancel(interaction);
    if (id === purgeChannel.SCOPE_ONE_BUTTON_ID) return purgeChannel.handleScopeOne(interaction);
    if (id === purgeChannel.SCOPE_ALL_BUTTON_ID) return purgeChannel.handleScopeAll(interaction);
    if (id === purgeChannel.CONFIRM_BUTTON_ID) return purgeChannel.handleConfirm(interaction);
    if (id === purgeChannel.CONFIRM_ALL_BUTTON_ID) return purgeChannel.handleConfirmAllButton(interaction);
    if (id === purgeChannel.CANCEL_BUTTON_ID) return purgeChannel.handleCancel(interaction);
    if (id === vetting.COMPLETE_BUTTON_ID) return vetting.handleComplete(interaction);
    if (id === vetting.INCOMPLETE_BUTTON_ID) return vetting.handleIncomplete(interaction);
    if (id === vetting.VIEW_INTAKE_BUTTON_ID) return vetting.handleViewIntake(interaction);
    if (tokensAdmin.isTokensButton(id)) return tokensAdmin.handleButton(interaction);
    if (cyberwareAdmin.isCyberwareButton(id)) return cyberwareAdmin.handleButton(interaction);
    if (gameTagsAdmin.isPageButton(id)) return gameTagsAdmin.handlePageButton(interaction);
    if (order.isOrderComponent(id)) return order.handleButton(interaction);
    if (questAdmin.isQuestComponent(id)) return questAdmin.handleButton(interaction);
    if (uploadsAdmin.isUploadsComponent(id)) return uploadsAdmin.handleButton(interaction);
    if (siteAdmin.isSiteComponent(id)) return siteAdmin.handleButton(interaction);
  },

  MODAL_IDS: [
    checkinInterval.MODAL_ID,
    councilContact.MODAL_ID,
    meetup.MODAL_ID,
    poke.MODAL_ID,
    purgeChannel.CONFIRM_ALL_MODAL_ID,
    rank.MODAL_ID,
    echo.MODAL_ID,
    warn.MODAL_ID,
    announce.MODAL_ID,
    osintUsername.MODAL_ID,
    ...order.MODAL_IDS,
    ...questAdmin.MODAL_IDS,
    ...uploadsAdmin.MODAL_IDS,
    ...siteAdmin.MODAL_IDS
  ],

  async handleModalSubmit(interaction) {
    const id = interaction.customId;
    if (id === checkinInterval.MODAL_ID) return checkinInterval.handleModalSubmit(interaction);
    if (id === councilContact.MODAL_ID) return councilContact.handleModalSubmit(interaction);
    if (id === meetup.MODAL_ID) return meetup.handleModalSubmit(interaction);
    if (id === poke.MODAL_ID) return poke.handleModalSubmit(interaction);
    if (id === purgeChannel.CONFIRM_ALL_MODAL_ID) return purgeChannel.handleConfirmAllModalSubmit(interaction);
    if (id === rank.MODAL_ID) return rank.handleModalSubmit(interaction);
    if (id === echo.MODAL_ID) return echo.handleModalSubmit(interaction);
    if (id === warn.MODAL_ID) return warn.handleModalSubmit(interaction);
    if (id === announce.MODAL_ID) return announce.handleModalSubmit(interaction);
    if (id === osintUsername.MODAL_ID) return osintUsername.handleModalSubmit(interaction);
    if (order.MODAL_IDS.includes(id)) return order.handleModal(interaction);
    if (questAdmin.MODAL_IDS.includes(id)) return questAdmin.handleModal(interaction);
    if (uploadsAdmin.MODAL_IDS.includes(id)) return uploadsAdmin.handleModal(interaction);
    if (siteAdmin.MODAL_IDS.includes(id)) return siteAdmin.handleModal(interaction);
  }
};
