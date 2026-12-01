const { EmbedBuilder } = require("discord.js");
const { discordTimestamp } = require("./time");

// First use of Discord embeds anywhere in this bot — every other message is a
// plain bold/emoji `content` string. Kept centralized here rather than
// scattered ad-hoc EmbedBuilder calls per file, so styling (colors, emoji)
// stays consistent as more embeds get added.

const PRIORITY_META = {
  notice: { label: "Notice", color: 0x95a5a6, emoji: "🔵" },
  alert: { label: "Alert", color: 0xf1c40f, emoji: "⚠️" },
  high_priority_alert: { label: "High-Priority Alert", color: 0xe67e22, emoji: "🟠" },
  critical: { label: "CRITICAL", color: 0xe74c3c, emoji: "🔴" }
};

// `task` is a row from the `tasks` table.
function taskEmbed(task) {
  const meta = PRIORITY_META[task.priority] ?? PRIORITY_META.notice;
  const participantIds = JSON.parse(task.participant_ids || "[]");

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`${meta.emoji} ${task.title}`)
    .addFields(
      { name: "Priority", value: meta.label, inline: true },
      { name: "Created by", value: `<@${task.creator_id}>`, inline: true }
    )
    .setFooter({ text: `Task #${task.id}` })
    .setTimestamp(new Date(`${task.updated_at}Z`));

  if (task.description) embed.setDescription(task.description);
  if (participantIds.length > 0) {
    embed.addFields({ name: "Participants", value: participantIds.map((id) => `<@${id}>`).join(", ") });
  }
  if (task.reminder_at) {
    embed.addFields({ name: "Reminder", value: discordTimestamp(task.reminder_at), inline: true });
  }

  return embed;
}

// `kind` is "later" or "never" — the two poke-DM response buttons.
function pokeResponseEmbed(user, kind) {
  const isNever = kind === "never";
  return new EmbedBuilder()
    .setColor(isNever ? 0x2c3e50 : 0x3498db)
    .setDescription(
      isNever ? `💀 ${user} responded to a poke: "Over my dead body."` : `⏳ ${user} responded to a poke: "I'll do it later."`
    );
}

// `details` is { mentally, spiritually, physically, notes } — any/all may be null.
function checkinEmbed(user, details) {
  const fields = [
    details.mentally && { name: "Mentally", value: details.mentally, inline: true },
    details.spiritually && { name: "Spiritually", value: details.spiritually, inline: true },
    details.physically && { name: "Physically", value: details.physically, inline: true },
    details.notes && { name: "Notes", value: details.notes }
  ].filter(Boolean);

  const embed = new EmbedBuilder().setColor(0x2ecc71).setDescription(`✅ ${user} checked in.`);
  if (fields.length > 0) embed.addFields(fields);
  else embed.setDescription(`✅ ${user} checked in. (no details given)`);

  return embed;
}

const GAME_PHASE_META = {
  lobby: { color: 0x3498db },
  submitting: { color: 0x95a5a6 },
  voting: { color: 0xf1c40f },
  reveal: { color: 0xe67e22 },
  finished: { color: 0x2ecc71 }
};

function scoreboardText(scores, playerIds) {
  const entries = playerIds.map((id) => [id, scores[id] || 0]).sort((a, b) => b[1] - a[1]);
  return entries.map(([id, score]) => `<@${id}> — **${score}**`).join("\n") || "No scores yet.";
}

// `game` is a row from the `games` table.
function gameLobbyEmbed(game) {
  const playerIds = JSON.parse(game.player_ids || "[]");
  return new EmbedBuilder()
    .setColor(GAME_PHASE_META.lobby.color)
    .setTitle("🎉 Fill in the Blank — Lobby")
    .addFields(
      { name: "Host", value: `<@${game.host_id}>`, inline: true },
      { name: `Players (${playerIds.length})`, value: playerIds.map((id) => `<@${id}>`).join(", ") || "None yet" }
    )
    .setFooter({ text: `Game #${game.id}` });
}

function gameRoundEmbed(game, submittedCount, totalCount) {
  return new EmbedBuilder()
    .setColor(GAME_PHASE_META.submitting.color)
    .setTitle(`Round ${game.round_number}`)
    .setDescription(game.prompt_text)
    .addFields(
      { name: "Submitted", value: `${submittedCount}/${totalCount}`, inline: true },
      { name: "Time left", value: discordTimestamp(game.phase_deadline_at), inline: true }
    )
    .setFooter({ text: `Game #${game.id}` });
}

// `submissions` is [{ answer_text }] in already-shuffled display order — no
// player_id exposed here, that's the whole point of the anonymized vote.
function gameVotingEmbed(game, submissions, votedCount, totalCount) {
  const list = submissions.map((s, i) => `**${i + 1}.** ${s.answer_text}`).join("\n\n");
  return new EmbedBuilder()
    .setColor(GAME_PHASE_META.voting.color)
    .setTitle(`Round ${game.round_number} — Vote!`)
    .setDescription(`${game.prompt_text}\n\n${list}`)
    .addFields(
      { name: "Voted", value: `${votedCount}/${totalCount}`, inline: true },
      { name: "Time left", value: discordTimestamp(game.phase_deadline_at), inline: true }
    )
    .setFooter({ text: `Game #${game.id}` });
}

// `submissions` is [{ player_id, answer_text, votes: string[] }]. `winnerIds`
// is the set of player_ids who won this round's point (can be >1 on a tie).
function gameRevealEmbed(game, submissions, winnerIds) {
  const playerIds = JSON.parse(game.player_ids || "[]");
  const scores = JSON.parse(game.scores || "{}");

  const lines = submissions
    .slice()
    .sort((a, b) => b.votes.length - a.votes.length)
    .map((s) => {
      const trophy = winnerIds.includes(s.player_id) ? " 🏆" : "";
      return `**${s.votes.length}** vote${s.votes.length === 1 ? "" : "s"} — <@${s.player_id}>${trophy}\n${s.answer_text}`;
    });

  return new EmbedBuilder()
    .setColor(GAME_PHASE_META.reveal.color)
    .setTitle(`Round ${game.round_number} — Results`)
    .setDescription(`${game.prompt_text}\n\n${lines.join("\n\n")}`)
    .addFields({ name: "Scoreboard", value: scoreboardText(scores, playerIds) })
    .setFooter({ text: `Game #${game.id}` });
}

function gameFinalEmbed(game) {
  const playerIds = JSON.parse(game.player_ids || "[]");
  const scores = JSON.parse(game.scores || "{}");
  const topScore = Math.max(0, ...playerIds.map((id) => scores[id] || 0));
  const champions = playerIds.filter((id) => (scores[id] || 0) === topScore && topScore > 0);

  return new EmbedBuilder()
    .setColor(GAME_PHASE_META.finished.color)
    .setTitle("🏆 Game Over — Fill in the Blank")
    .setDescription(
      champions.length > 0
        ? `${champions.map((id) => `<@${id}>`).join(" & ")} ${champions.length > 1 ? "win" : "wins"} with ${topScore} point${topScore === 1 ? "" : "s"}!`
        : "No winner this time."
    )
    .addFields({ name: "Final Scoreboard", value: scoreboardText(scores, playerIds) })
    .setFooter({ text: `Game #${game.id} — ${game.round_number} round${game.round_number === 1 ? "" : "s"} played` });
}

// RoN awards a letter grade per mission (S best, then A+, A ... F worst) --
// reuses the same color intent as PRIORITY_META (green=good ... red=bad)
// rather than inventing a new palette. Key order here is best-to-worst and
// drives the /ron My Stats breakdown order.
const GRADE_META = {
  S: { color: 0xf5c518, emoji: "⭐" },
  "A+": { color: 0x1abc9c, emoji: "💎" },
  A: { color: 0x2ecc71, emoji: "🟢" },
  B: { color: 0x3498db, emoji: "🔵" },
  C: { color: 0xf1c40f, emoji: "🟡" },
  D: { color: 0xe67e22, emoji: "🟠" },
  F: { color: 0xe74c3c, emoji: "🔴" }
};

// Formats total seconds as M:SS for display -- time_seconds is stored
// normalized (see schema.sql) so this is the only place it gets turned back
// into a human-readable clock.
function formatRunTime(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

// `run` is a row from the `ron_runs` table.
function ronRunEmbed(run) {
  const meta = GRADE_META[run.grade] ?? GRADE_META.F;
  const missionLabel = run.mission === "other" ? run.mission_other || "Custom/Other" : run.mission;

  return new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`${meta.emoji} Ready or Not — Run Logged`)
    .addFields(
      { name: "Squad", value: run.squad, inline: true },
      { name: "Grade", value: run.grade, inline: true },
      { name: "Time", value: formatRunTime(run.time_seconds), inline: true },
      { name: "Mission", value: missionLabel },
      { name: "Roster", value: run.roster },
      { name: "Difficulty/Modifiers", value: run.difficulty, inline: true },
      { name: "Logged by", value: `<@${run.submitted_by_id}>`, inline: true }
    )
    .setFooter({ text: `Run #${run.id}` })
    .setTimestamp(new Date(`${run.created_at}Z`));
}

// `runs` is ron_runs rows, most-recent first (see ron.js's fetchRecentRuns).
function ronHistoryEmbed(runs) {
  if (runs.length === 0) {
    return new EmbedBuilder().setColor(0x95a5a6).setTitle("🕒 Ready or Not — Recent Runs").setDescription("No runs logged yet — use `/ron` to log one.");
  }

  const lines = runs.map((run) => {
    const meta = GRADE_META[run.grade] ?? GRADE_META.F;
    const missionLabel = run.mission === "other" ? run.mission_other || "Custom/Other" : run.mission;
    return `${meta.emoji} **${run.grade}** — ${formatRunTime(run.time_seconds)} — ${missionLabel}\nSquad **${run.squad}** — <@${run.submitted_by_id}> — ${discordTimestamp(run.created_at)}`;
  });

  return new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle("🕒 Ready or Not — Recent Runs")
    .setDescription(lines.join("\n\n"))
    .setFooter({ text: `Showing ${runs.length} most recent` });
}

// `entries` is [[missionLabel, run]] -- one best run per mission (best grade,
// tied broken by fastest time; see ron.js's fetchLeaderboard), sorted by
// missionLabel.
function ronLeaderboardEmbed(entries) {
  if (entries.length === 0) {
    return new EmbedBuilder().setColor(0x95a5a6).setTitle("🏆 Ready or Not — Leaderboard").setDescription("No runs logged yet — use `/ron` to log one.");
  }

  const lines = entries.map(([missionLabel, run]) => {
    const meta = GRADE_META[run.grade] ?? GRADE_META.F;
    return `${meta.emoji} **${missionLabel}** — ${run.grade} in ${formatRunTime(run.time_seconds)} — Squad **${run.squad}** (<@${run.submitted_by_id}>)`;
  });

  return new EmbedBuilder().setColor(0xf1c40f).setTitle("🏆 Ready or Not — Leaderboard").setDescription(lines.join("\n"));
}

// `user` is the requesting User. `runs` is ALL of that user's ron_runs rows,
// most-recent first -- the count/breakdown cover every run, the displayed
// list is capped to keep the embed short.
function ronStatsEmbed(user, runs) {
  const title = `👤 ${user.username}'s Ready or Not Stats`;
  if (runs.length === 0) {
    return new EmbedBuilder().setColor(0x95a5a6).setTitle(title).setDescription("No runs logged yet — use `/ron` to log one.");
  }

  const gradeCounts = runs.reduce((acc, run) => {
    acc[run.grade] = (acc[run.grade] || 0) + 1;
    return acc;
  }, {});
  const breakdown = Object.keys(GRADE_META)
    .map((g) => `${g}: ${gradeCounts[g] || 0}`)
    .join("   ");

  const recentLines = runs.slice(0, 5).map((run) => {
    const meta = GRADE_META[run.grade] ?? GRADE_META.F;
    const missionLabel = run.mission === "other" ? run.mission_other || "Custom/Other" : run.mission;
    return `${meta.emoji} **${run.grade}** — ${formatRunTime(run.time_seconds)} — ${missionLabel} (Squad ${run.squad})`;
  });

  return new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle(title)
    .addFields(
      { name: "Total runs", value: String(runs.length), inline: true },
      { name: "Grade breakdown", value: breakdown, inline: true },
      { name: "Most recent", value: recentLines.join("\n") }
    );
}

const WARNING_COLOR = 0xf39c12; // amber
const BUG_REPORT_COLOR = 0xc0392b; // dark red

// Keys are the values of the announce color dropdown
// (src/lib/hubs/admin/announce.js). Hex values reuse PRIORITY_META's where
// they overlap so announcements and tasks read as one palette.
const ANNOUNCEMENT_COLORS = {
  purple: { label: "Purple (default)", color: 0x9b59b6, emoji: "🟣" }, // reads as "institutional"
  blue: { label: "Blue", color: 0x3498db, emoji: "🔵" },
  green: { label: "Green", color: 0x2ecc71, emoji: "🟢" },
  gold: { label: "Gold", color: 0xf1c40f, emoji: "🟡" },
  orange: { label: "Orange", color: 0xe67e22, emoji: "🟠" },
  red: { label: "Red", color: 0xe74c3c, emoji: "🔴" },
  grey: { label: "Grey", color: 0x95a5a6, emoji: "⚪" }
};
const DEFAULT_ANNOUNCEMENT_COLOR = "purple";

// `agent`/`issuedBy` are mention-able (User or GuildMember). `count` is the
// agent's total warning count including this one.
function warningEmbed(agent, issuedBy, reason, count) {
  return new EmbedBuilder()
    .setColor(WARNING_COLOR)
    .setTitle("⚠️ Warning issued")
    .addFields(
      { name: "Agent", value: `${agent}`, inline: true },
      { name: "Issued by", value: `${issuedBy}`, inline: true },
      { name: "Warning #", value: `${count}`, inline: true },
      { name: "Reason", value: reason }
    )
    .setTimestamp();
}

// No author/attribution field on purpose — same anonymity principle as
// Echo, just embed-shaped instead of raw content. `colorKey` is a key of
// ANNOUNCEMENT_COLORS; anything unknown/missing falls back to the default.
function announcementEmbed(title, body, colorKey) {
  const meta = ANNOUNCEMENT_COLORS[colorKey] ?? ANNOUNCEMENT_COLORS[DEFAULT_ANNOUNCEMENT_COLOR];
  return new EmbedBuilder().setColor(meta.color).setTitle(title).setDescription(body).setFooter({ text: "📢 Announcement" }).setTimestamp();
}

// `details` may be null (optional field on the report modal).
function bugReportEmbed(reporter, summary, details) {
  const embed = new EmbedBuilder()
    .setColor(BUG_REPORT_COLOR)
    .setTitle("🐛 Bug/Issue Reported")
    .addFields({ name: "Reported by", value: `${reporter}`, inline: true }, { name: "Summary", value: summary })
    .setTimestamp();
  if (details) embed.addFields({ name: "Details", value: details });
  return embed;
}

// Posted once ever per distinct unmatched "Playing X" activity name (see
// src/lib/gameTags.js) -- discordId is whoever was first seen playing it.
function unmatchedGameActivityEmbed(discordId, activityName) {
  return new EmbedBuilder()
    .setColor(BUG_REPORT_COLOR)
    .setTitle("🎮 Unrecognized game activity")
    .setDescription(
      `<@${discordId}> was seen playing **${activityName}**, which doesn't match any entry in \`gameTags\` (or \`gameTagAliases\`) in config.json.`
    )
    .addFields({
      name: "To start tracking it",
      value: "Add it to `gameTags` (or, if it's just a spelling variant of an existing tag, add it under that tag in `gameTagAliases`) and restart the bot."
    })
    .setTimestamp();
}

// `message` is the target Message from the "Quote" context-menu command;
// `quotedBy` is whoever ran it. Reuses ANNOUNCEMENT_COLORS' purple -- same
// "institutional" read as an announcement, just author-attributed instead of
// anonymous. Only the first image attachment is embedded (Discord embeds
// support exactly one) -- other attachments/images on the original message
// aren't represented here, just its text and a jump link back to the rest.
function quoteEmbed(message, quotedBy) {
  const embed = new EmbedBuilder()
    .setColor(ANNOUNCEMENT_COLORS[DEFAULT_ANNOUNCEMENT_COLOR].color)
    .setAuthor({ name: message.author.tag, iconURL: message.author.displayAvatarURL() })
    .setDescription(message.content || null)
    .addFields({ name: "Source", value: `[Jump to message](${message.url}) in ${message.channel}` })
    .setFooter({ text: `Quoted by ${quotedBy.tag}` })
    .setTimestamp(message.createdAt);

  const image = message.attachments.find((a) => a.contentType?.startsWith("image/"));
  if (image) embed.setImage(image.url);

  return embed;
}

module.exports = {
  PRIORITY_META,
  ANNOUNCEMENT_COLORS,
  DEFAULT_ANNOUNCEMENT_COLOR,
  taskEmbed,
  quoteEmbed,
  pokeResponseEmbed,
  checkinEmbed,
  gameLobbyEmbed,
  gameRoundEmbed,
  gameVotingEmbed,
  gameRevealEmbed,
  gameFinalEmbed,
  GRADE_META,
  ronRunEmbed,
  ronHistoryEmbed,
  ronLeaderboardEmbed,
  ronStatsEmbed,
  warningEmbed,
  announcementEmbed,
  bugReportEmbed,
  unmatchedGameActivityEmbed
};
