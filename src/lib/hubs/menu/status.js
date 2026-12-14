const { ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder, MessageFlags } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { getMemberTier, isTrustedFewPlus, TIER_LABELS } = require("../../permissions");
const { effectiveIntervalHours } = require("../../checkins");
const { discordTimestamp } = require("../../time");
const tokens = require("../../tokens");
const { setState, getState } = require("../pendingState");
const vetting = require("../admin/vetting");
const rank = require("../admin/rank");
const tokensAdmin = require("../admin/tokens");
const intake = require("../../intake");
const { VIEW_ID: VIEW_OWN_INTAKE_ID } = require("./intake");

const SELF_BUTTON_ID = "mn:status:self";
const USER_SELECT_ID = "mn:status:user";
const ADMIN_PREFIX = "mn:status:admin:";

// Shortcuts from another agent's status into the matching /a flow, with that
// agent already picked. Never shown on your own status -- same Trusted Few+
// gate as /a itself, re-checked live on click.
const ADMIN_ACTIONS = [
  ["vetting", "Vetting", ButtonStyle.Primary, vetting],
  ["rank", "Rank", ButtonStyle.Primary, rank],
  ["tokens", "Grant/Remove Tokens", ButtonStyle.Success, tokensAdmin],
  // Not a flow: opens the intake in its own ephemeral message.
  ["intake", "View intake", ButtonStyle.Secondary, { startFor: intake.replyWithIntake }]
];

function adminComponents() {
  return [
    new ActionRowBuilder().addComponents(
      ADMIN_ACTIONS.map(([key, label, style]) => new ButtonBuilder().setCustomId(ADMIN_PREFIX + key).setLabel(label).setStyle(style))
    )
  ];
}

// On your own status: "View my intake" once you've submitted one. Handled by
// the intake hub, which only ever shows the clicker their own intake.
function selfComponents(userId) {
  if (!intake.getLatest(userId)) return [];
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(VIEW_OWN_INTAKE_ID).setLabel("View my intake").setEmoji("📋").setStyle(ButtonStyle.Secondary)
    )
  ];
}

// Viewing someone else's status is Trusted Few+ only — same gate as the
// original standalone command. Everyone else only ever sees their own, so
// they don't get a component to pick with at all.
function components(invokerIsTrustedFewPlus) {
  if (!invokerIsTrustedFewPlus) return [];
  return [
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("View another agent's status (optional)...")
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(SELF_BUTTON_ID).setLabel("Show my own status").setStyle(ButtonStyle.Secondary)
    )
  ];
}

function statusContent(targetUser, targetMember, viewingSelf) {
  const targetTier = getMemberTier(targetMember);
  const userRow = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(targetUser.id);
  const completed = new Set(userRow ? JSON.parse(userRow.vetting_checklist) : []);

  const checklistLines = config.vettingChecklist.map((item, i) => `${completed.has(i) ? "✅" : "⬜"} ${item}`);
  const tierLabel = targetTier ? TIER_LABELS[targetTier] : "No tier assigned";
  const heading = viewingSelf ? "**Current tier:**" : `**${targetUser.tag}'s current tier:**`;

  const subjectToCheckins = targetTier && targetTier !== "randoms";
  let checkinLine = "";
  if (subjectToCheckins) {
    const intervalHours = effectiveIntervalHours(userRow);
    const isCustom = userRow?.checkin_interval_hours !== null && userRow?.checkin_interval_hours !== undefined;
    const lastCheckin = userRow?.last_checkin_at ? discordTimestamp(userRow.last_checkin_at, "R") : "never";
    checkinLine = `\n\n**CCN check-in:** every ${intervalHours}h${isCustom ? " (custom)" : ""} — last check-in: ${lastCheckin}`;
  }

  const intakeRow = intake.getLatest(targetUser.id);
  const intakeLine = intakeRow
    ? `\n\n**Intake:** submitted ${discordTimestamp(intakeRow.submitted_at, "D")}`
    : `\n\n**Intake:** not yet${viewingSelf ? " — `/m` → Intake" : ""}`;

  const tokenLines = `\n\n**Tokens:**\n${tokens.formatBalances(tokens.getBalances(targetUser.id))}`;

  return `${heading} ${tierLabel}\n\n**Vetting checklist:**\n${checklistLines.join("\n")}${intakeLine}${checkinLine}${tokenLines}`;
}

async function handleSelf(interaction) {
  const content = statusContent(interaction.user, interaction.member, true);
  return interaction.update({ content, components: selfComponents(interaction.user.id) });
}

// Entry point for a main-menu "Status" click: shows the picker (view another
// agent) for Trusted Few+, or jumps straight to the invoker's own status
// otherwise.
async function start(interaction) {
  // Outside the home guild (DMs, other servers via user install) there's no
  // CCN member on the interaction: ack first, then look the user up in the
  // home guild for their tier. Own status only -- the picker and its /a
  // shortcuts depend on the home-guild member and stay there.
  if (interaction.guildId !== process.env.GUILD_ID) {
    await interaction.update({ content: "Loading status...", components: [] });
    const home = await interaction.client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    const member = home ? await home.members.fetch(interaction.user.id).catch(() => null) : null;
    return interaction.editReply({ content: statusContent(interaction.user, member, true), components: selfComponents(interaction.user.id) });
  }

  if (!isTrustedFewPlus(interaction.member)) {
    return handleSelf(interaction);
  }

  return interaction.update({ content: "View your own status, or another agent's:", components: components(true) });
}

async function handleUserSelect(interaction) {
  const targetUser = interaction.users.first();

  // Ack before any network I/O below (guild/member fetch) -- Discord's
  // 3-second first-response window can't survive real I/O ahead of it on
  // this machine's known intermittent latency.
  await interaction.update({ content: "Loading status...", components: [] });

  const guild = interaction.guild ?? (await interaction.client.guilds.fetch(interaction.guildId).catch(() => null));
  const targetMember = guild ? await guild.members.fetch(targetUser.id).catch(() => null) : null;
  if (!targetMember) {
    return interaction.editReply({ content: "Could not find that member in this server." });
  }

  const viewingSelf = targetUser.id === interaction.user.id;
  const content = statusContent(targetUser, targetMember, viewingSelf);
  if (viewingSelf) return interaction.editReply({ content, components: selfComponents(interaction.user.id) });

  setState(interaction.message.id, { statusTarget: targetUser });
  await interaction.editReply({ content, components: adminComponents() });
}

async function handleAdminButton(interaction) {
  if (!isTrustedFewPlus(interaction.member)) {
    return interaction.reply({ content: "This requires Trusted Few tier or higher.", flags: MessageFlags.Ephemeral });
  }
  const { statusTarget } = getState(interaction.message.id);
  if (!statusTarget) {
    return interaction.update({ content: "This status view expired. Open it again with `/m` → Status.", components: [] });
  }
  if (statusTarget.id === interaction.user.id) {
    return interaction.reply({ content: "You can't change your own status from here.", flags: MessageFlags.Ephemeral });
  }

  const action = ADMIN_ACTIONS.find(([key]) => ADMIN_PREFIX + key === interaction.customId);
  if (!action) return;
  // The flow's later screens are "ab:" components; fromMenu makes their
  // "Back to menu" return to /m instead of /a (see interactionCreate.js).
  if (action[0] === "intake") return intake.replyWithIntake(interaction, statusTarget);
  setState(interaction.message.id, { fromMenu: true });
  return action[3].startFor(interaction, statusTarget);
}

module.exports = { SELF_BUTTON_ID, USER_SELECT_ID, ADMIN_PREFIX, components, start, handleSelf, handleUserSelect, handleAdminButton, isTrustedFewPlus };
