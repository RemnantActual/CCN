const {
  ActionRowBuilder,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown
} = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const { getMemberTier, tierRank, isCouncil, TIER_LABELS } = require("../../permissions");
const { fetchAllMembers, resolveGuild } = require("../../members");
const { setState, getState, clearState } = require("../pendingState");

const { TIER_ORDER } = config;

// One flow for both directions (replaces the old separate Promote and Demote
// buttons). Pick an agent, then pick their new rank. Moving someone UP applies
// straight away; moving someone DOWN asks for a reason first, which is DMed to
// the agent and reported to adminAlerts, as Demote always did. Council rules:
// only Council can put someone into Council or change a Council member's rank.
const USER_SELECT_ID = "ab:rank:user";
const TIER_SELECT_ID = "ab:rank:tier";
const MODAL_ID = "ab:rank:modal";

const MAX_CONTENT_LENGTH = 2000;

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Agent to re-rank..."))];
}

// Everyone grouped by rank, highest first. Higher ranks are listed in full
// first; if the message runs out of room, the lower groups get "+N more".
function rosterContent(members) {
  const groups = new Map([...TIER_ORDER].reverse().map((t) => [t, []]));
  const untiered = [];
  for (const member of members.values()) {
    if (member.user.bot) continue;
    const tier = getMemberTier(member);
    (tier ? groups.get(tier) : untiered).push(escapeMarkdown(member.displayName));
  }

  const sections = [...groups.entries()].map(([tier, names]) => [TIER_LABELS[tier], names]);
  if (untiered.length > 0) sections.push(["No rank", untiered]);
  const total = sections.reduce((n, [, names]) => n + names.length, 0);

  const footer = "\n\nPick an agent to change their rank:";
  let content = `**Ranks** — ${total} agents`;
  for (const [label, names] of sections) {
    names.sort((a, b) => a.localeCompare(b));
    const head = `\n\n**${label}** (${names.length})\n`;
    if (names.length === 0) {
      content += `${head}_none_`;
      continue;
    }
    // Reserve room for this group's header, the footer, and the headers of
    // the groups still to come, so a big group can't crowd out the rest.
    const later = sections.slice(sections.findIndex(([l]) => l === label) + 1);
    const reserve = footer.length + later.reduce((n, [l, ns]) => n + l.length + String(ns.length).length + 20, 0);
    let line = "";
    let shown = 0;
    for (const name of names) {
      const next = (shown ? line + ", " : "") + name;
      const moreNote = ` _+${names.length - shown - 1} more_`;
      if (content.length + head.length + next.length + moreNote.length + reserve > MAX_CONTENT_LENGTH) break;
      line = next;
      shown++;
    }
    if (shown < names.length) line += `${shown ? " " : ""}_+${names.length - shown} more_`;
    content += head + line;
  }
  return content + footer;
}

// Entry point for /a → Rank: everyone's current rank, plus the agent picker.
async function start(interaction) {
  // Ack before the member fetch (see memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Loading ranks...", components: [] });
  const guild = await resolveGuild(interaction);
  const members = guild ? await fetchAllMembers(guild, "Rank roster") : null;
  if (!members) {
    return interaction.editReply({ content: "Could not load the member list — you can still pick an agent:", components: components() });
  }
  return interaction.editReply({ content: rosterContent(members), components: components() });
}

function tierSelectComponents(agent, currentTier, invokerIsCouncil) {
  const options = [...TIER_ORDER]
    .reverse()
    .filter((t) => t !== currentTier && (t !== "council" || invokerIsCouncil))
    .map((t) => {
      const up = !currentTier || tierRank(t) > tierRank(currentTier);
      return {
        label: TIER_LABELS[t],
        value: t,
        description: up ? "Promote" : "Demote — reason required",
        emoji: { name: up ? "⬆️" : "⬇️" }
      };
    });
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(TIER_SELECT_ID).setPlaceholder(`New rank for ${agent.tag}...`.slice(0, 100)).addOptions(options)
    )
  ];
}

function rankScreen(interaction, agent, member) {
  const currentTier = getMemberTier(member);
  const currentLabel = currentTier ? TIER_LABELS[currentTier] : "No rank";
  const heading = `**${escapeMarkdown(agent.tag)}** — current rank: **${currentLabel}**`;

  if (currentTier === "council" && !isCouncil(interaction.member)) {
    clearState(interaction.message.id);
    return { content: `${heading}\n\nOnly Council members can change a Council member's rank.`, components: [] };
  }
  setState(interaction.message.id, { agent, currentTier });
  return { content: `${heading}\n\nPick their new rank:`, components: tierSelectComponents(agent, currentTier, isCouncil(interaction.member)) };
}

// Also the entry point from /m Status's admin buttons, which already know the agent.
async function startFor(interaction, agent, member) {
  const cached = member ?? interaction.guild?.members.cache.get(agent.id);
  if (cached) return interaction.update(rankScreen(interaction, agent, cached));

  // Not cached: ack first, then fetch.
  await interaction.deferUpdate();
  const guild = await resolveGuild(interaction);
  const fetched = guild ? await guild.members.fetch(agent.id).catch(() => null) : null;
  if (!fetched) return interaction.editReply({ content: `Could not find ${agent.tag} in this server.`, components: [] });
  return interaction.editReply(rankScreen(interaction, agent, fetched));
}

function handleUserSelect(interaction) {
  return startFor(interaction, interaction.users.first(), interaction.members?.first());
}

function buildReasonModal(agentTag, targetTier) {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle(`Demote ${agentTag} → ${TIER_LABELS[targetTier]}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("reason").setLabel("Reason for demotion").setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true)
      )
    );
}

function handleTierSelect(interaction) {
  const { agent, currentTier } = getState(interaction.message.id);
  if (!agent) {
    return interaction.update({ content: "Something went wrong — the selected agent was lost. Start over with `/a`.", components: [] });
  }
  const targetTier = interaction.values[0];
  const isDemotion = currentTier && tierRank(targetTier) < tierRank(currentTier);
  if (isDemotion) {
    // The modal must be the immediate response, so no I/O before it.
    setState(interaction.message.id, { targetTier });
    return interaction.showModal(buildReasonModal(agent.tag, targetTier));
  }
  clearState(interaction.message.id);
  return applyRank(interaction, agent, targetTier, null);
}

function handleModalSubmit(interaction) {
  const { agent, targetTier } = getState(interaction.message.id);
  clearState(interaction.message.id);
  if (!agent || !targetTier) {
    return interaction.update({ content: "Something went wrong — start over with `/a`.", components: [] });
  }
  return applyRank(interaction, agent, targetTier, interaction.fields.getTextInputValue("reason").trim());
}

async function reportToAdminAlerts(interaction, content) {
  const alertChannel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  if (alertChannel) await alertChannel.send({ content }).catch(() => {});
}

async function applyRank(interaction, agent, targetTier, reason) {
  await interaction.update({ content: "Updating rank...", components: [] });

  const guild = await resolveGuild(interaction);
  const targetMember = guild ? await guild.members.fetch(agent.id).catch(() => null) : null;
  if (!targetMember) return interaction.editReply({ content: "Could not find that member in this server." });

  // Re-read the rank live at apply time -- it may have changed since the
  // select was shown, and Discord roles are the source of truth.
  const currentTier = getMemberTier(targetMember);
  const invokerIsCouncil = isCouncil(interaction.member);
  if (currentTier === targetTier) {
    return interaction.editReply({ content: `${targetMember} is already **${TIER_LABELS[targetTier]}**.` });
  }
  if ((targetTier === "council" || currentTier === "council") && !invokerIsCouncil) {
    return interaction.editReply({ content: "Only Council members can move someone into or out of Council." });
  }
  const isDemotion = currentTier && tierRank(targetTier) < tierRank(currentTier);
  if (isDemotion && !reason) {
    return interaction.editReply({ content: `${targetMember}'s rank changed since you opened this — start over with \`/a\` → Rank.` });
  }

  const newRoleId = config.roles[targetTier];
  if (!newRoleId) return interaction.editReply({ content: `No role ID configured for tier "${targetTier}" in config.json.` });

  const allTierRoleIds = Object.values(config.roles).filter(Boolean);
  const rolesToRemove = allTierRoleIds.filter((id) => id !== newRoleId && targetMember.roles.cache.has(id));
  if (rolesToRemove.length > 0) await targetMember.roles.remove(rolesToRemove).catch(() => {});
  if (!targetMember.roles.cache.has(newRoleId)) await targetMember.roles.add(newRoleId).catch(() => {});

  db.prepare(`
    INSERT INTO users (discord_id, tier, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(discord_id) DO UPDATE SET tier = ?, updated_at = datetime('now')
  `).run(agent.id, targetTier, targetTier);

  const from = currentTier ? TIER_LABELS[currentTier] : "No rank";
  const verb = isDemotion ? "demoted" : "promoted";
  const summary = `${targetMember} ${verb} **${from} → ${TIER_LABELS[targetTier]}** by ${interaction.user}.${reason ? `\nReason: ${reason}` : ""}`;
  console.log(`Rank change by ${interaction.user.tag}: ${agent.tag} ${currentTier} -> ${targetTier}.${reason ? ` Reason: ${reason}` : ""}`);

  await interaction.editReply({ content: summary });
  if (isDemotion) await reportToAdminAlerts(interaction, summary);

  await targetMember.user
    .send(`Your Outer Heaven tier has been ${isDemotion ? "changed" : "updated"} to **${TIER_LABELS[targetTier]}**.${reason ? `\nReason: ${reason}` : ""}`)
    .catch(() => {});
}

module.exports = { USER_SELECT_ID, TIER_SELECT_ID, MODAL_ID, components, start, startFor, handleUserSelect, handleTierSelect, handleModalSubmit };
