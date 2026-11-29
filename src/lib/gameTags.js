const { ActivityType } = require("discord.js");
const db = require("../db/db");
const config = require("../config");
const { unmatchedGameActivityEmbed } = require("./embeds");

// Discord's reported activity name won't always match our curated spelling
// exactly (trademark symbols, launcher name vs. game name, edition suffixes).
// Strip that noise down to a bare comparable form before matching.
function normalize(str) {
  // Strip ™®© BEFORE NFKD-normalizing -- NFKD's compatibility decomposition
  // turns "™" into the literal letters "TM" (and similarly for ®/©), so
  // stripping after normalizing would silently fail to remove them (it'd
  // leave "elden ringtm nightreign" instead of "elden ring nightreign").
  return str
    .replace(/[™®©]/g, "")
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

// Clip recorders rewrite the presence name: Medal reports "Valorant with
// Medal" instead of "Valorant". Strip that suffix so the real game name is
// what gets matched, deduped and reported. Anchored to the end so a game
// actually named "Medal of Honor" is untouched.
function stripRecorderSuffix(name) {
  if (!name) return name;
  return name.replace(/\s+with\s+medal\s*$/i, "").trim();
}

// normalized name -> canonical tag, built from config.gameTags plus every
// alias in config.gameTagAliases. Rebuilt on every call rather than cached
// at module load, since config.json can change without a code change (only
// a restart), and this stays cheap at 17-ish entries.
function buildMatchIndex() {
  const index = new Map();
  for (const tag of config.gameTags) {
    index.set(normalize(tag), tag);
  }
  for (const [tag, aliases] of Object.entries(config.gameTagAliases || {})) {
    for (const alias of aliases) {
      index.set(normalize(alias), tag);
    }
  }
  return index;
}

// Exact-normalized matching, not fuzzy substring -- deliberately, to avoid
// false positives (e.g. "Overwatch 2" incorrectly tagging "Overwatch").
// Mismatches get reported to admins (see reportUnmatchedActivity) and fixed
// by adding a tag or alias, not by loosening the match.
function matchGameTag(activityName) {
  if (!activityName) return null;
  return buildMatchIndex().get(normalize(activityName)) ?? null;
}

function getUserGameTags(discordId) {
  const row = db.prepare("SELECT game_tags FROM users WHERE discord_id = ?").get(discordId);
  return row ? JSON.parse(row.game_tags) : [];
}

// Full replace -- used by the manual /lfg "My Games" edit (a multi-select
// naturally returns the complete new selection) and, as a union, by
// autoTagFromActivities below. Same upsert shape as vetting.js's users
// upsert.
function setUserGameTags(discordId, tags) {
  const json = JSON.stringify(tags);
  db.prepare(
    `INSERT INTO users (discord_id, game_tags, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(discord_id) DO UPDATE SET game_tags = ?, updated_at = datetime('now')`
  ).run(discordId, json, json);
}

// Fires once ever per distinct unmatched activity name -- the dedupe check
// is a DB row (normalized_name is UNIQUE), not in-memory state, so it
// survives bot restarts too.
async function reportUnmatchedActivity(client, discordId, activityName) {
  const normalized = normalize(activityName);
  if (!normalized) return;

  const existing = db.prepare("SELECT 1 FROM unmatched_game_activities WHERE normalized_name = ?").get(normalized);
  if (existing) return;

  db.prepare(
    "INSERT INTO unmatched_game_activities (normalized_name, activity_name, first_seen_id) VALUES (?, ?, ?)"
  ).run(normalized, activityName, discordId);

  // Unrecognized-game alerts have their own channel; fall back to adminAlerts
  // if it isn't configured.
  const channelId = config.channels.gameAlerts || config.channels.adminAlerts;
  const alertChannel = await client.channels.fetch(channelId).catch(() => null);
  if (alertChannel) {
    await alertChannel.send({ embeds: [unmatchedGameActivityEmbed(discordId, activityName)] }).catch(() => {});
  }
  console.log(`Game tags: unmatched activity "${activityName}" (reported to ${channelId}, first seen from ${discordId})`);
}

// Additive only -- a tag means "a game you play", not "currently playing",
// so presence flickering off never un-tags anyone. Skips the DB write
// entirely if nothing new was found, to avoid needless writes on every
// presence flicker for an already-tagged game.
async function autoTagFromActivities(client, discordId, activities) {
  const current = new Set(getUserGameTags(discordId));
  const before = current.size;

  for (const activity of activities) {
    if (activity.type !== ActivityType.Playing) continue;

    const name = stripRecorderSuffix(activity.name);
    if (!name) continue;

    const tag = matchGameTag(name);
    if (tag) {
      current.add(tag);
    } else {
      await reportUnmatchedActivity(client, discordId, name);
    }
  }

  if (current.size > before) {
    setUserGameTags(discordId, [...current]);
  }
}

module.exports = {
  normalize,
  stripRecorderSuffix,
  matchGameTag,
  getUserGameTags,
  setUserGameTags,
  autoTagFromActivities,
  reportUnmatchedActivity
};
