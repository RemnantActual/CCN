const { ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { discordTimestamp } = require("../../time");
const { effectiveIntervalHours } = require("../../checkins");
const poke = require("./poke");
const checkinInterval = require("./checkinInterval");
const { setState, getState } = require("../pendingState");

const MS_PER_HOUR = 3600000;
const USER_SELECT_ID = "ab:checkins:user";
const OVERVIEW_BUTTON_ID = "ab:checkins:overview";
const POKE_BUTTON_ID = "ab:checkins:poke:"; // + discordId
const DONE_BUTTON_ID = "ab:checkins:done";
// Per-agent actions shown under that agent's history.
const INTERVAL_BUTTON_ID = "ab:checkins:act:interval";
const POKE_ONE_BUTTON_ID = "ab:checkins:act:poke";

// Discord hard-caps a message at 5 action rows of 5 buttons each. One row is
// reserved for Done, so at most 4 rows / 20 poke buttons can fit alongside it.
const MAX_POKE_BUTTONS = 20;

// Same tier scope as the missed-checkin sweep in src/lib/scheduler.js.
const CHECKIN_ROLE_IDS = ["cognizants", "trustedFew", "council"].map((tier) => config.roles[tier]).filter(Boolean);

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Pick an agent: history, interval, poke...")
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(OVERVIEW_BUTTON_ID).setLabel("Show overview (all agents)").setStyle(ButtonStyle.Secondary)
    )
  ];
}

async function agentHistoryContent(agent) {
  const userRow = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(agent.id);
  const agentIntervalHours = effectiveIntervalHours(userRow);
  const isCustom = userRow?.checkin_interval_hours !== null && userRow?.checkin_interval_hours !== undefined;

  const rows = db.prepare("SELECT checked_in_at FROM checkins WHERE discord_id = ? ORDER BY checked_in_at DESC LIMIT 15").all(agent.id);
  const intervalLine = `Check-in window: **${agentIntervalHours}h**${isCustom ? " (custom)" : " (server default)"}`;

  if (rows.length === 0) return `${agent.tag} has no recorded check-ins.\n${intervalLine}`;
  const lines = rows.map((r) => discordTimestamp(r.checked_in_at, "f"));
  return `**Check-in history for ${agent.tag}:**\n${intervalLine}\n${lines.join("\n")}`;
}

// Compact, label-friendly version of "how overdue" -- replaces the old
// per-agent text line entirely, since the whole status now lives in each
// button's own label instead of a separate wall of text above them.
function formatAgo(hoursSince, everCheckedIn) {
  if (!everCheckedIn) return "never checked in";
  if (hoursSince >= 48) return `${Math.floor(hoursSince / 24)}d ago`;
  return `${Math.floor(hoursSince)}h ago`;
}

// Split from the old single overviewContent(): gathers the raw per-agent
// data once, so the poke-button labels can be built from it without
// fetching the member list twice.
async function overviewData(client, guildId) {
  const guild = await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return null;

  const members = await guild.members.fetch();
  const now = Date.now();
  const lines = [];

  for (const member of members.values()) {
    if (member.user.bot) continue;
    const hasCheckinRole = CHECKIN_ROLE_IDS.some((roleId) => member.roles.cache.has(roleId));
    if (!hasCheckinRole) continue;

    const userRow = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(member.id);
    const intervalHours = effectiveIntervalHours(userRow);
    const lastCheckin = userRow?.last_checkin_at ? new Date(userRow.last_checkin_at + "Z").getTime() : member.joinedTimestamp;
    const hoursSince = (now - lastCheckin) / MS_PER_HOUR;
    const overdue = hoursSince >= intervalHours;

    lines.push({
      overdue,
      discordId: member.id,
      tag: member.user.tag,
      ago: formatAgo(hoursSince, Boolean(userRow?.last_checkin_at))
    });
  }

  lines.sort((a, b) => Number(b.overdue) - Number(a.overdue));
  return lines;
}

// Pure buttons, no accompanying status text — one 👉 Poke button per overdue
// agent (label carries their tag + how overdue they are, capped at
// MAX_POKE_BUTTONS by Discord's 5-row/25-button hard limit, one row reserved
// for Done), plus Done to close the overview out. Poking here never
// re-checks "are they still overdue" at click time (same as the
// missed-checkin alert's poke button) — a slightly stale poke is harmless,
// it's just a reminder DM.
function overviewComponents(lines) {
  const overdue = lines.filter((l) => l.overdue).slice(0, MAX_POKE_BUTTONS);
  const rows = [];
  for (let i = 0; i < overdue.length; i += 5) {
    const chunk = overdue.slice(i, i + 5);
    rows.push(
      new ActionRowBuilder().addComponents(
        chunk.map((l) =>
          new ButtonBuilder().setCustomId(POKE_BUTTON_ID + l.discordId).setLabel(`👉 ${l.tag} — ${l.ago}`.slice(0, 80)).setStyle(ButtonStyle.Primary)
        )
      )
    );
  }
  rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(DONE_BUTTON_ID).setLabel("Done").setStyle(ButtonStyle.Secondary)));
  return rows;
}

async function handleUserSelect(interaction) {
  const agent = interaction.users.first();
  setState(interaction.message.id, { agent });
  const content = await agentHistoryContent(agent);
  await interaction.update({
    content,
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(INTERVAL_BUTTON_ID).setLabel("Set interval").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(POKE_ONE_BUTTON_ID).setLabel("👉 Poke").setStyle(ButtonStyle.Primary)
      )
    ]
  });
}

// Both open a modal, which has to be the first response -- the agent comes
// from pendingState, so there's no I/O ahead of it.
function handleAgentAction(interaction) {
  const { agent } = getState(interaction.message.id);
  if (!agent) {
    return interaction.update({ content: "This panel expired. Open it again with `/a` → Checkins.", components: [] });
  }
  const mod = interaction.customId === INTERVAL_BUTTON_ID ? checkinInterval : poke;
  return mod.showModalFor(interaction, agent);
}

async function handleOverviewButton(interaction) {
  await interaction.update({ content: "Loading overview...", components: [] });
  const lines = await overviewData(interaction.client, interaction.guildId);
  if (!lines) {
    return interaction.editReply({ content: "Could not resolve this server — try again in a moment." });
  }

  const overdueCount = lines.filter((l) => l.overdue).length;
  let content = overdueCount === 0 ? "✅ No one is overdue to check in right now." : "**Overdue — tap to poke:**";
  if (overdueCount > MAX_POKE_BUTTONS) {
    content += ` _(showing ${MAX_POKE_BUTTONS} of ${overdueCount})_`;
  }

  await interaction.editReply({ content, components: overviewComponents(lines) });
}

async function handlePokeButton(interaction) {
  // Ack immediately, before any real network I/O below (fetching the user,
  // sending the DM) -- Discord only allows 3 seconds for the first response,
  // and this bot's host machine has known intermittent latency (see memory:
  // ccn-bot-dns-flakiness) that can easily blow through that window,
  // producing "Unknown interaction" if the ack waits on that work first.
  // deferUpdate() buys the usual 15-minute editReply() window instead.
  await interaction.deferUpdate();

  const discordId = interaction.customId.slice(POKE_BUTTON_ID.length);
  const agent = await interaction.client.users.fetch(discordId).catch(() => null);

  const delivered = agent ? await poke.sendPokeDm(agent, null) : false;

  // Rebuild every row, swapping only the clicked button for its "done" state
  // and leaving every other agent's poke button (and Done) exactly as-is.
  const rows = interaction.message.components.map(
    (row) =>
      new ActionRowBuilder().addComponents(
        row.components.map((component) => {
          const builder = ButtonBuilder.from(component);
          if (component.customId !== interaction.customId) return builder;
          return delivered
            ? builder.setDisabled(true).setStyle(ButtonStyle.Success).setLabel("✅ Poked")
            : builder.setDisabled(true).setStyle(ButtonStyle.Danger).setLabel("❌ Poke failed (DMs closed)");
        })
      )
  );

  await interaction.editReply({ components: rows });
}

async function handleDoneButton(interaction) {
  await interaction.update({ content: "Closed.", components: [] });
}

module.exports = {
  USER_SELECT_ID,
  OVERVIEW_BUTTON_ID,
  POKE_BUTTON_ID,
  DONE_BUTTON_ID,
  INTERVAL_BUTTON_ID,
  POKE_ONE_BUTTON_ID,
  components,
  handleUserSelect,
  handleAgentAction,
  handleOverviewButton,
  handlePokeButton,
  handleDoneButton
};
