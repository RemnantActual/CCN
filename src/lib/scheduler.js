const cron = require("node-cron");
const db = require("../db/db");
const config = require("../config");
const { discordTimestamp } = require("./time");
const { effectiveIntervalHours } = require("./checkins");
const { runGameRoundSweep } = require("./hubs/games/cardGame");
const { missedCheckinPokeButton, clearPokeDms } = require("./hubs/admin/poke");
const { runOrderSweep } = require("./orders/orders");
const siteOrder = require("./orders/siteOrder");
const { runQuestSweep } = require("./quests/board");
const { pollUploads } = require("./uploads");
const { runBirthdaySweep } = require("./birthdays");
const war = require("./war");
const warAlerts = require("./warAlerts");

const MS_PER_HOUR = 3600000;

// CCN check-ins apply to vetted operatives (Cognizants and above) — Randoms/Vetting
// members haven't been onboarded as agents yet, so they're excluded from the sweep.
const CHECKIN_ROLE_IDS = ["cognizants", "trustedFew", "council"]
  .map((tier) => config.roles[tier])
  .filter(Boolean);

async function runMissedCheckinSweep(client) {
  const guild = client.guilds.cache.get(process.env.GUILD_ID);
  if (!guild) return;

  const alertChannel = await client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  const members = await guild.members.fetch();

  const now = Date.now();

  for (const member of members.values()) {
    if (member.user.bot) continue;
    const hasCheckinRole = CHECKIN_ROLE_IDS.some((roleId) => member.roles.cache.has(roleId));
    if (!hasCheckinRole) continue;

    const userRow = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(member.id);
    const intervalHours = effectiveIntervalHours(userRow);
    const lastCheckin = userRow?.last_checkin_at
      ? new Date(userRow.last_checkin_at + "Z").getTime()
      : member.joinedTimestamp;

    const hoursSinceCheckin = (now - lastCheckin) / MS_PER_HOUR;
    if (hoursSinceCheckin < intervalHours) continue;

    const lastAlert = db
      .prepare("SELECT * FROM missed_checkin_alerts WHERE discord_id = ? ORDER BY alerted_at DESC LIMIT 1")
      .get(member.id);
    const hoursSinceAlert = lastAlert
      ? (now - new Date(lastAlert.alerted_at + "Z").getTime()) / MS_PER_HOUR
      : Infinity;

    if (hoursSinceAlert < intervalHours) continue;

    const { lastInsertRowid: alertId } = db.prepare(
      "INSERT INTO missed_checkin_alerts (discord_id, window_started_at) VALUES (?, ?)"
    ).run(member.id, userRow?.last_checkin_at || new Date(lastCheckin).toISOString());

    // A fresh alert supersedes everything from the previous one: the old
    // alert (and its poke button) in adminAlerts, and any poke DMs the agent
    // got since. Best-effort — either may already be gone.
    if (lastAlert?.message_id) {
      const oldChannel = await client.channels.fetch(lastAlert.channel_id).catch(() => null);
      if (oldChannel) await oldChannel.messages.delete(lastAlert.message_id).catch(() => {});
    }
    await clearPokeDms(client, member.id);

    if (alertChannel) {
      const alertMessage = await alertChannel
        .send({
          content: `Missed check-in: ${member} has not checked in for over ${intervalHours}h (last check-in: ${
            userRow?.last_checkin_at ? discordTimestamp(userRow.last_checkin_at, "R") : "never"
          }).`,
          components: [missedCheckinPokeButton(member.id)]
        })
        .catch(() => null);
      if (alertMessage) {
        db.prepare("UPDATE missed_checkin_alerts SET channel_id = ?, message_id = ? WHERE id = ?").run(
          alertMessage.channelId,
          alertMessage.id,
          alertId
        );
      }
    }
  }
}

// Task reminders are set in minutes (as low as 15), so this needs a much
// tighter sweep than the hourly missed-checkin one above — DB-persisted
// rather than an in-memory setTimeout so a pm2 restart between "set" and
// "due" can't silently drop it.
async function runTaskReminderSweep(client) {
  const dueTasks = db.prepare("SELECT * FROM tasks WHERE reminder_at IS NOT NULL AND reminder_at <= datetime('now')").all();

  for (const task of dueTasks) {
    // Clear first — if thread.send() below is slow, an overlapping sweep
    // tick can't pick the same row up and double-fire the reminder.
    db.prepare("UPDATE tasks SET reminder_at = NULL WHERE id = ?").run(task.id);

    const thread = await client.channels.fetch(task.thread_id).catch(() => null);
    if (!thread) continue; // task's thread is gone -- nothing left to remind

    const participantIds = JSON.parse(task.participant_ids || "[]");
    const mentionIds = [...new Set([task.creator_id, ...participantIds])];

    await thread
      .send({
        content: `⏰ Reminder: **${task.title}**\n${mentionIds.map((id) => `<@${id}>`).join(" ")}`,
        allowedMentions: { users: mentionIds }
      })
      .catch(() => {});
  }
}

// Personal reminders are set in the same minutes-granularity as Task's (15min
// floor), so this reuses that exact cadence — DB-persisted rather than an
// in-memory setTimeout so a pm2 restart between "set" and "due" can't
// silently drop it. Unlike Task's reminder_at (cleared to NULL, entity kept),
// this DELETEs the whole row on fire — a personal one-shot reminder has no
// entity left behind to leave a NULL on.
async function runPersonalReminderSweep(client) {
  const due = db.prepare("SELECT * FROM personal_reminders WHERE remind_at <= datetime('now')").all();

  for (const reminder of due) {
    // Delete first — if user.send() below is slow, an overlapping sweep
    // tick can't pick the same row up and double-fire it.
    db.prepare("DELETE FROM personal_reminders WHERE id = ?").run(reminder.id);

    const user = await client.users.fetch(reminder.discord_id).catch(() => null);
    if (!user) continue;

    const content = reminder.note ? `⏰ Reminder: ${reminder.note}` : "⏰ Reminder! (no note was given)";
    await user.send(content).catch(() => {}); // best-effort, no retry, same as every other DM in this bot
  }
}

function startScheduler(client) {
  cron.schedule(config.ccn.sweepCronExpression, () => {
    runMissedCheckinSweep(client).catch((err) => console.error("CCN sweep failed:", err));
  });
  cron.schedule("0 * * * *", () => {
    runBirthdaySweep(client).catch((err) => console.error("Birthday sweep failed:", err));
  });
  cron.schedule("* * * * *", () => {
    runTaskReminderSweep(client).catch((err) => console.error("Task reminder sweep failed:", err));
  });
  // Round phases are timed in seconds (as low as 60s to vote), so this needs
  // a much tighter sweep than either of the above — 6-field node-cron syntax
  // for a seconds-level interval. Same DB-persisted-deadline reasoning as the
  // task reminder sweep: survives a pm2 restart mid-round without losing track.
  cron.schedule("*/15 * * * * *", () => {
    runGameRoundSweep(client).catch((err) => console.error("Game round sweep failed:", err));
  });
  cron.schedule("* * * * *", () => {
    runPersonalReminderSweep(client).catch((err) => console.error("Personal reminder sweep failed:", err));
  });
  // /a Order: deadline expiry, and a minute of credit for voice orders.
  cron.schedule("* * * * *", () => {
    runOrderSweep(client)
      .catch((err) => console.error("Order sweep failed:", err))
      .then(() => siteOrder.tick(client)); // after it, so an order that just expired comes off the website
  });
  // Quest board: expire past-deadline quests, refund expired bounties.
  cron.schedule("* * * * *", () => {
    runQuestSweep(client).catch((err) => console.error("Quest sweep failed:", err));
  });
  // The war: earnings waiting to go out, and last hour's chat (src/lib/war.js).
  cron.schedule("* * * * *", () => {
    war.tick().catch((err) => console.error("War earnings failed:", err));
  });
  // WAR ALERTs to war.alertChannel (src/lib/warAlerts.js).
  cron.schedule("* * * * *", () => {
    warAlerts.tick(client).catch((err) => console.error("War alerts failed:", err));
  });
  // New YouTube uploads from the curated channel list.
  cron.schedule("*/10 * * * *", () => {
    pollUploads(client).catch((err) => console.error("Upload poll failed:", err));
  });
}

module.exports = { startScheduler, runMissedCheckinSweep, runTaskReminderSweep, runPersonalReminderSweep };
