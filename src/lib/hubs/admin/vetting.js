const { ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder, StringSelectMenuBuilder } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { setState, getState, clearState } = require("../pendingState");

const { getMemberTier, tierRank, TIER_LABELS } = require("../../permissions");
const { fetchAllMembers } = require("../../members");
const intake = require("../../intake");

const USER_SELECT_ID = "ab:vetting:user";
const ROSTER_SELECT_PREFIX = "ab:vetting:roster:"; // + page index (custom ids must be unique per message)
const ITEM_SELECT_ID = "ab:vetting:item";
const COMPLETE_BUTTON_ID = "ab:vetting:complete";
const INCOMPLETE_BUTTON_ID = "ab:vetting:incomplete";
const VIEW_INTAKE_BUTTON_ID = "ab:vetting:intake";

// Discord caps a message at 5 rows and a select at 25 options. One row is the
// "Agent to update..." user picker (covers anyone past the roster cap), and
// one is left free for the hub's "Back to menu" button -- so 3 roster selects.
const OPTIONS_PER_SELECT = 25;
const MAX_ROSTER_SELECTS = 3;
const MAX_CONTENT_LENGTH = 2000;

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Agent to update..."))];
}

function completedSet(discordId) {
  const userRow = db.prepare("SELECT vetting_checklist FROM users WHERE discord_id = ?").get(discordId);
  return new Set(userRow ? JSON.parse(userRow.vetting_checklist) : []);
}

// One ✅/⬜ per checklist item, in checklist order -- compact enough for roster lines.
function itemStrip(completed) {
  return config.vettingChecklist.map((_, i) => (completed.has(i) ? "✅" : "⬜")).join("");
}

// Full named checklist for one agent, e.g. "✅ Background intake complete".
function checklistLines(completed) {
  return config.vettingChecklist.map((item, i) => `${completed.has(i) ? "✅" : "⬜"} ${item}`).join("\n");
}

function agentChecklistContent(agent, prompt) {
  const completed = completedSet(agent.id);
  const done = config.vettingChecklist.filter((_, i) => completed.has(i)).length;
  return `**Vetting — ${agent.tag}** · ${done}/${config.vettingChecklist.length} complete\n${checklistLines(completed)}\n\n${prompt}`;
}

function statusEmoji(done, total) {
  if (total > 0 && done >= total) return "✅";
  if (done > 0) return "🟨";
  return "⬜";
}

// Every non-bot member, with tier and checklist progress. Unfinished vetting
// sorts first (least progress first), then by tier, lowest first.
async function rosterData(interaction) {
  const guild = interaction.guild ?? (await interaction.client.guilds.fetch(interaction.guildId).catch(() => null));
  if (!guild) return null;
  const members = await fetchAllMembers(guild, "Vetting roster");
  if (!members) return null;
  const total = config.vettingChecklist.length;

  const roster = [];
  for (const member of members.values()) {
    if (member.user.bot) continue;
    const tier = getMemberTier(member);
    const completed = completedSet(member.id);
    const done = config.vettingChecklist.filter((_, i) => completed.has(i)).length;
    roster.push({
      strip: itemStrip(completed),
      id: member.id,
      tag: member.user.tag,
      tier,
      tierLabel: tier ? TIER_LABELS[tier] : "No tier",
      done,
      total,
      complete: total > 0 && done >= total
    });
  }

  roster.sort(
    (a, b) =>
      Number(a.complete) - Number(b.complete) ||
      a.done - b.done ||
      (a.tier ? tierRank(a.tier) : -1) - (b.tier ? tierRank(b.tier) : -1) ||
      a.tag.localeCompare(b.tag)
  );
  return roster;
}

function rosterContent(roster) {
  const completeCount = roster.filter((r) => r.complete).length;
  const legend = config.vettingChecklist.map((item, i) => `${i + 1}. ${item}`).join(" · ");
  const header = `**Vetting roster** — ${completeCount}/${roster.length} fully vetted\nItems: ${legend}\nPick an agent to update:\n`;
  const lines = roster.map((r) => `${statusEmoji(r.done, r.total)} **${r.tag}** — ${r.tierLabel} · ${r.done}/${r.total} ${r.strip}`);

  let content = header;
  for (let i = 0; i < lines.length; i++) {
    const remaining = lines.length - i;
    const more = `\n_…and ${remaining} more_`;
    if (content.length + lines[i].length + 1 + more.length > MAX_CONTENT_LENGTH) {
      content += more;
      break;
    }
    content += `\n${lines[i]}`;
  }
  return content;
}

function rosterComponents(roster) {
  const rows = [];
  const capped = roster.slice(0, OPTIONS_PER_SELECT * MAX_ROSTER_SELECTS);
  for (let page = 0; page * OPTIONS_PER_SELECT < capped.length; page++) {
    const chunk = capped.slice(page * OPTIONS_PER_SELECT, (page + 1) * OPTIONS_PER_SELECT);
    const first = page * OPTIONS_PER_SELECT + 1;
    rows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(ROSTER_SELECT_PREFIX + page)
          .setPlaceholder(`Agents ${first}–${first + chunk.length - 1} of ${roster.length}...`)
          .addOptions(
            chunk.map((r) => ({
              label: r.tag.slice(0, 100),
              value: r.id,
              description: `${r.tierLabel} · ${r.done}/${r.total} ${r.strip}`.slice(0, 100),
              emoji: { name: statusEmoji(r.done, r.total) }
            }))
          )
      )
    );
  }
  rows.push(
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId(USER_SELECT_ID)
        .setPlaceholder(roster.length > capped.length ? "Not listed above? Pick any agent..." : "Or pick any agent...")
    )
  );
  return rows;
}

// Entry point for /a → Vetting: the full roster with each agent's status.
async function start(interaction) {
  // Ack before the member fetch (see memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Loading vetting roster...", components: [] });
  const roster = await rosterData(interaction).catch((err) => {
    console.error("Vetting roster: failed to build roster:", err);
    return null;
  });
  if (!roster) {
    return interaction.editReply({ content: "Could not load the member list — try again in a moment.", components: components() });
  }
  return interaction.editReply({ content: rosterContent(roster), components: rosterComponents(roster) });
}

async function handleRosterSelect(interaction) {
  const discordId = interaction.values[0];
  const cached = interaction.client.users.cache.get(discordId);
  if (cached) return startFor(interaction, cached);

  // Not cached: ack first, then fetch.
  await interaction.deferUpdate();
  const agent = await interaction.client.users.fetch(discordId).catch(() => null);
  if (!agent) {
    return interaction.editReply({ content: "Could not find that agent — start over with `/a`.", components: [] });
  }
  setState(interaction.message.id, { agent });
  return interaction.editReply({ content: agentChecklistContent(agent, "Which item to update?"), components: itemSelectComponents(agent) });
}

function itemSelectComponents(agent) {
  const completed = completedSet(agent.id);
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(ITEM_SELECT_ID)
        .setPlaceholder(`Checklist item for ${agent.tag}...`.slice(0, 100))
        .addOptions(
          config.vettingChecklist.map((label, i) => ({
            label: label.slice(0, 100),
            value: String(i),
            description: completed.has(i) ? "Complete" : "Not complete",
            emoji: { name: completed.has(i) ? "✅" : "⬜" }
          }))
        )
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(VIEW_INTAKE_BUTTON_ID).setLabel("View intake").setEmoji("📋").setStyle(ButtonStyle.Secondary)
    )
  ];
}

// Opens the agent's intake answers in a separate ephemeral message, so the
// checklist screen stays put. DOB and legal name only for Council.
function handleViewIntake(interaction) {
  const { agent } = getState(interaction.message.id);
  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }
  return intake.replyWithIntake(interaction, agent);
}

function checkedButtonComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(COMPLETE_BUTTON_ID).setLabel("Mark complete ✅").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(INCOMPLETE_BUTTON_ID).setLabel("Mark incomplete ⬜").setStyle(ButtonStyle.Secondary)
    )
  ];
}

// Also the entry point from /m Status's admin buttons, which already know the agent.
function startFor(interaction, agent) {
  setState(interaction.message.id, { agent });
  return interaction.update({ content: agentChecklistContent(agent, "Which item to update?"), components: itemSelectComponents(agent) });
}

function handleUserSelect(interaction) {
  return startFor(interaction, interaction.users.first());
}

function handleItemSelect(interaction) {
  const { agent } = getState(interaction.message.id);
  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }

  const itemIndex = parseInt(interaction.values[0], 10);
  setState(interaction.message.id, { itemIndex });
  const itemLabel = config.vettingChecklist[itemIndex];

  return interaction.update({ content: agentChecklistContent(agent, `Set "${itemLabel}" to:`), components: checkedButtonComponents() });
}

async function setChecked(interaction, checked) {
  const { agent, itemIndex } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!agent || itemIndex === undefined) {
    return interaction.update({ content: "Something went wrong — start over with `/a`.", components: [] });
  }

  const userRow = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(agent.id);
  const completed = new Set(userRow ? JSON.parse(userRow.vetting_checklist) : []);

  if (checked) completed.add(itemIndex);
  else completed.delete(itemIndex);

  db.prepare(`
    INSERT INTO users (discord_id, vetting_checklist, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(discord_id) DO UPDATE SET vetting_checklist = ?, updated_at = datetime('now')
  `).run(agent.id, JSON.stringify([...completed]), JSON.stringify([...completed]));

  const itemLabel = config.vettingChecklist[itemIndex];

  await interaction.update({
    content: agentChecklistContent(agent, `${checked ? "✅ Checked" : "⬜ Unchecked"} "${itemLabel}".`),
    components: []
  });

  await agent.send(`Your vetting checklist was updated: "${itemLabel}" is now ${checked ? "✅ complete" : "⬜ incomplete"}.`).catch(() => {});
}

module.exports = {
  USER_SELECT_ID,
  ROSTER_SELECT_PREFIX,
  ITEM_SELECT_ID,
  COMPLETE_BUTTON_ID,
  INCOMPLETE_BUTTON_ID,
  VIEW_INTAKE_BUTTON_ID,
  components,
  start,
  startFor,
  handleUserSelect,
  handleRosterSelect,
  handleItemSelect,
  handleViewIntake,
  handleComplete: (interaction) => setChecked(interaction, true),
  handleIncomplete: (interaction) => setChecked(interaction, false)
};
