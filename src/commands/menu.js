const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ApplicationIntegrationType, InteractionContextType, MessageFlags } = require("discord.js");
const { setState, getState, clearState } = require("../lib/hubs/pendingState");
const { isBack } = require("../lib/hubs/backButton");

const checkin = require("../lib/hubs/menu/checkin");
const convert = require("../lib/hubs/menu/convert");
const random = require("../lib/hubs/menu/random");
const paper = require("../lib/hubs/menu/paper");
const status = require("../lib/hubs/menu/status");
const task = require("../lib/hubs/menu/task");
const bugReport = require("../lib/hubs/menu/bugReport");
const pigpen = require("../lib/hubs/menu/pigpen");
const binary = require("../lib/hubs/menu/binary");
const cursedText = require("../lib/hubs/menu/cursedText");
const tarot = require("../lib/hubs/menu/tarot");
const dice = require("../lib/hubs/menu/dice");
const scp = require("../lib/hubs/menu/scp");
const verse = require("../lib/hubs/menu/verse");
const revelation = require("../lib/hubs/menu/revelation");
const tokens = require("../lib/hubs/menu/tokens");
const cyberware = require("../lib/hubs/menu/cyberware");
const quests = require("../lib/hubs/menu/quests");
const intake = require("../lib/hubs/menu/intake");
const intakeRecords = require("../lib/intake");

const MAIN_PREFIX = "mn:main:";

// One action row per category, one button colour per row, with the legend in
// the message text (buttons can't carry a row heading). Discord caps a message
// at 5 rows of 5 buttons, so no category may exceed 5 and there can be at most 5.
// Actions are [key, label, homeOnly] -- homeOnly marks tools that need the
// home guild (Task creates private threads in the current channel), hidden
// when /m runs anywhere else (DMs, other servers via user install).
const CATEGORIES = [
  {
    name: "User",
    emoji: "🟩",
    style: ButtonStyle.Success,
    actions: [
      ["checkin", "Checkin"],
      ["status", "Status"],
      ["tokens", "Tokens"],
      ["cyberware", "Cyberware"],
      ["task", "Task", true]
    ]
  },
  {
    name: "Tools",
    emoji: "🟦",
    style: ButtonStyle.Primary,
    actions: [
      ["convert", "Convert"],
      ["random", "Random"],
      ["dice", "Dice"]
    ]
  },
  {
    name: "Ciphers",
    emoji: "⬛",
    style: ButtonStyle.Secondary,
    actions: [
      ["pigpen", "Pigpen"],
      ["binary", "Binary"],
      ["cursed-text", "Cursed Text"]
    ]
  },
  {
    name: "Oracle",
    emoji: "🟥",
    style: ButtonStyle.Danger,
    actions: [
      ["tarot-hexcode", "Tarot: HEXCODE"],
      ["tarot-audit", "Tarot: AUDIT"],
      ["verse", "Bible Verse"],
      ["revelation", "Revelation"]
    ]
  },
  {
    name: "Extras",
    emoji: "⬛",
    style: ButtonStyle.Secondary,
    actions: [
      ["intake", "Intake"],
      ["quests", "Quests", true],
      ["scp", "SCP Lookup"],
      ["paper", "Random Paper"],
      ["bug-report", "Report a Bug/Issue"]
    ]
  }
];

const MENU_CONTENT = `Pick a tool:\n${CATEGORIES.map((c) => `${c.emoji} ${c.name}`).join(" · ")}`;

// Intake is one-time: hidden once the member has submitted it.
const intakeDone = (userId) => !!intakeRecords.getLatest(userId);

function mainMenuComponents(inHomeGuild, userId) {
  const hideIntake = intakeDone(userId);
  return CATEGORIES.map(({ style, actions }) =>
    actions
      .filter(([, , homeOnly]) => inHomeGuild || !homeOnly)
      .filter(([key]) => !(key === "intake" && hideIntake))
      .map(([key, label]) => new ButtonBuilder().setCustomId(MAIN_PREFIX + key).setLabel(label).setStyle(style))
  )
    .filter((buttons) => buttons.length)
    .map((buttons) => new ActionRowBuilder().addComponents(buttons));
}

// "Back to menu" (see lib/hubs/backButton.js): drops whatever the abandoned
// flow left in pendingState, keeping the launcher's own file/public options.
function backToMain(interaction) {
  const { file, public: publicPost } = getState(interaction.message.id);
  clearState(interaction.message.id);
  if (file || publicPost) setState(interaction.message.id, { ...(file && { file }), ...(publicPost && { public: true }) });
  return interaction.update({
    content: MENU_CONTENT,
    embeds: [],
    attachments: [],
    components: mainMenuComponents(interaction.guildId === process.env.GUILD_ID, interaction.user.id)
  });
}

module.exports = {
  // Registered globally (see deploy-commands.js) and installable to a user
  // account as well as a guild, so /m works in DMs, group DMs and other
  // servers -- not just the home guild.
  global: true,
  data: new SlashCommandBuilder()
    .setName("m")
    .setDescription("Everyday commands, via buttons instead of separate commands")
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel)
    .addAttachmentOption((opt) => opt.setName("file").setDescription("File to convert (only used if you pick Convert)").setRequired(false))
    .addBooleanOption((opt) => opt.setName("public").setDescription("Post Bible Verse / Tarot / Revelation / Tokens results publicly (default: only you see them)").setRequired(false)),

  async execute(interaction) {
    const file = interaction.options.getAttachment("file");
    const publicPost = interaction.options.getBoolean("public") ?? false;

    await interaction.reply({ content: MENU_CONTENT, components: mainMenuComponents(interaction.guildId === process.env.GUILD_ID, interaction.user.id), flags: MessageFlags.Ephemeral });

    if (file || publicPost) {
      const message = await interaction.fetchReply();
      setState(message.id, { ...(file && { file }), ...(publicPost && { public: true }) });
    }
  },

  MAIN_PREFIX,

  async handleButton(interaction) {
    if (isBack(interaction.customId, MAIN_PREFIX)) return backToMain(interaction);
    const key = interaction.customId.slice(MAIN_PREFIX.length);

    // Retired in favour of Discord's own built-in timestamp and reminder
    // features; a menu opened before the change can still carry the buttons.
    if (key === "timestamp" || key === "reminder") {
      return interaction.update({
        content: `${key === "timestamp" ? "Timestamp" : "Reminder"} was retired, since Discord now has this built in.\n\n${MENU_CONTENT}`,
        components: mainMenuComponents(interaction.guildId === process.env.GUILD_ID, interaction.user.id)
      });
    }

    if (key === "checkin") return checkin.handleButton(interaction);
    if (key === "random") return random.handle(interaction);
    if (key === "paper") return paper.start(interaction);
    if (key === "convert") return interaction.update({ content: "Pick the target format:", components: convert.components() });
    if (key === "task") return task.start(interaction);
    if (key === "bug-report") return bugReport.handleButton(interaction);
    if (key === "pigpen") return pigpen.start(interaction);
    if (key === "binary") return binary.start(interaction);
    if (key === "cursed-text") return cursedText.start(interaction);
    if (key === "dice") return dice.start(interaction);
    if (key === "tarot-hexcode") return tarot.start(interaction, "hexcode");
    if (key === "tarot-audit") return tarot.start(interaction, "audit");
    if (key === "scp") return scp.start(interaction);
    if (key === "verse") return verse.start(interaction);
    if (key === "revelation") return revelation.start(interaction);
    if (key === "tokens") return tokens.start(interaction);
    if (key === "cyberware") return cyberware.start(interaction);
    if (key === "quests") return quests.start(interaction);
    if (key === "intake") return intake.start(interaction);

    if (key === "status") return status.start(interaction);
  },

  async handleSelectMenu(interaction) {
    const id = interaction.customId;

    if (id === convert.FORMAT_SELECT_ID) return convert.handleFormatSelect(interaction);
    if (id === status.USER_SELECT_ID) return status.handleUserSelect(interaction);
    if (id === task.USER_SELECT_ID) return task.handleUserSelect(interaction);
    if (id === dice.COUNT_SELECT_ID) return dice.handleCountSelect(interaction);
    if (id === dice.TYPE_SELECT_ID) return dice.handleTypeSelect(interaction);
    if (cyberware.isCyberwareSelect(id)) return cyberware.handleSelectMenu(interaction);
  },

  async handleOtherButton(interaction) {
    const id = interaction.customId;

    if (id === status.SELF_BUTTON_ID) return status.handleSelf(interaction);
    if (id.startsWith(status.ADMIN_PREFIX)) return status.handleAdminButton(interaction);
    if (id === task.SOLO_BUTTON_ID) return task.handleSoloButton(interaction);
    if (id === pigpen.ENCRYPT_BUTTON_ID || id === pigpen.DECRYPT_BUTTON_ID) return pigpen.handleButton(interaction);
    if (id === binary.ENCODE_BUTTON_ID || id === binary.DECODE_BUTTON_ID) return binary.handleButton(interaction);
    if (id.startsWith(cursedText.LEVEL_PREFIX)) return cursedText.handleLevelButton(interaction);
    if (id === paper.ANY_BUTTON_ID || id === paper.MIND_BODY_BUTTON_ID) return paper.handlePoolButton(interaction);
    if (id.startsWith(tarot.SPREAD_PREFIX)) return tarot.handleSpreadButton(interaction);
    if (id.startsWith(revelation.DEPTH_PREFIX)) return revelation.handleDepthButton(interaction);
    if (cyberware.isCyberwareButton(id)) return cyberware.handleButton(interaction);
    if (intake.isIntakeComponent(id)) return intake.handleButton(interaction);
  },

  MODAL_IDS: [task.MODAL_ID, bugReport.MODAL_ID, pigpen.MODAL_ID, binary.MODAL_ID, cursedText.MODAL_ID, tarot.MODAL_ID, scp.MODAL_ID],

  async handleModalSubmit(interaction) {
    if (interaction.customId === task.MODAL_ID) return task.handleModalSubmit(interaction);
    if (interaction.customId === bugReport.MODAL_ID) return bugReport.handleModalSubmit(interaction);
    if (interaction.customId === pigpen.MODAL_ID) return pigpen.handleModalSubmit(interaction);
    if (interaction.customId === binary.MODAL_ID) return binary.handleModalSubmit(interaction);
    if (interaction.customId === cursedText.MODAL_ID) return cursedText.handleModalSubmit(interaction);
    if (interaction.customId === tarot.MODAL_ID) return tarot.handleModalSubmit(interaction);
    if (interaction.customId === scp.MODAL_ID) return scp.handleModalSubmit(interaction);
  }
};
