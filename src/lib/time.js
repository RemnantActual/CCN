// SQLite's datetime('now') stores "YYYY-MM-DD HH:MM:SS" in UTC with no timezone
// suffix. Appending "Z" is how the rest of the codebase parses these as UTC.
function discordTimestamp(sqliteUtcString, style = "R") {
  const unixSeconds = Math.floor(new Date(sqliteUtcString + "Z").getTime() / 1000);
  return `<t:${unixSeconds}:${style}>`;
}

function discordTimestampFromUnix(unixSeconds, style = "R") {
  return `<t:${unixSeconds}:${style}>`;
}

// Converts a wall-clock date/time as observed in a given IANA timezone into a
// real UTC unix timestamp, correctly handling DST by looking up the zone's
// offset at that specific moment rather than assuming a fixed offset.
function zonedTimeToUnix(year, monthIndex, day, hour, minute, timeZone) {
  const guess = new Date(Date.UTC(year, monthIndex, day, hour, minute));

  // Date.UTC silently normalizes out-of-range values (e.g. Feb 30 -> Mar 2),
  // so comparing the parts back tells us whether the input was a real date.
  if (
    guess.getUTCFullYear() !== year ||
    guess.getUTCMonth() !== monthIndex ||
    guess.getUTCDate() !== day
  ) {
    return null;
  }

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "longOffset"
  }).formatToParts(guess);

  const offsetPart = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  const normalized = offsetPart.replace("−", "-"); // ICU sometimes uses a Unicode minus
  const match = normalized.match(/GMT([+-])(\d{1,2}):?(\d{2})?/);
  if (!match) return null;

  const sign = match[1] === "-" ? -1 : 1;
  const offsetMinutes = sign * (parseInt(match[2], 10) * 60 + parseInt(match[3] || "0", 10));

  const actualUtcMs = guess.getTime() - offsetMinutes * 60000;
  return Math.floor(actualUtcMs / 1000);
}

module.exports = { discordTimestamp, discordTimestampFromUnix, zonedTimeToUnix };
