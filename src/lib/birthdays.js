const db = require("../db/db");
const config = require("../config");
const intake = require("./intake");

// Pings the missed check-in alerts channel on members' birthdays, from the date
// of birth on their submitted intake. Birth dates are Council-only and Trusted
// Few read that channel too, so it only ever says whose day it is: no age, no year.

const TIME_ZONE = "America/New_York";
const FROM_HOUR = 9; // mornings, not midnight

// The day, month, year and hour right now on the server's clock.
function localNow(now) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  return Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
}

// "04/25/1995" (or "1995-04-25") -> { month: 4, day: 25 }
function monthAndDay(dob) {
  const text = String(dob ?? "").trim();
  const m = /^(\d{1,2})\/(\d{1,2})\/\d{4}$/.exec(text) ?? /^\d{4}-(\d{1,2})-(\d{1,2})$/.exec(text);
  return m && { month: Number(m[1]), day: Number(m[2]) };
}

// Born on February 29: celebrated on the 28th when there's no 29th.
function isBirthday(dob, today) {
  const born = monthAndDay(dob);
  if (!born) return false;
  const leap = new Date(Date.UTC(today.year, 1, 29)).getUTCMonth() === 1;
  const day = born.month === 2 && born.day === 29 && !leap ? 28 : born.day;
  return born.month === today.month && day === today.day;
}

// Runs hourly, so a birthday still goes out that day if the bot was off at 9 or
// the post failed. birthday_pings makes it once per member per year.
async function runBirthdaySweep(client, now = new Date()) {
  const today = localNow(now);
  if (today.hour < FROM_HOUR) return;
  const ids = db.prepare("SELECT DISTINCT discord_id FROM intake_responses WHERE status = 'submitted'").all().map((r) => r.discord_id);
  const due = ids.filter((id) => isBirthday(intake.getLatest(id).dob, today) &&
    !db.prepare("SELECT 1 FROM birthday_pings WHERE discord_id = ? AND year = ?").get(id, today.year));
  if (!due.length) return;

  const guild = client.guilds.cache.get(process.env.GUILD_ID);
  const channel = guild && (await client.channels.fetch(config.channels.adminAlerts));
  if (!channel) return;
  const roles = [config.roles.trustedFew, config.roles.council].filter(Boolean);
  for (const id of due) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) continue; // left the server
    await channel.send({
      content: `🎂 It's ${member}'s birthday today! ${roles.map((r) => `<@&${r}>`).join(" ")}`,
      allowedMentions: { roles }
    });
    db.prepare("INSERT OR IGNORE INTO birthday_pings (discord_id, year) VALUES (?, ?)").run(id, today.year);
  }
}

module.exports = { runBirthdaySweep, isBirthday, localNow };
