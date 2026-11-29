const db = require("../db/db");
const config = require("../config");

// YouTube upload announcements. Admins curate a list of channels (/a →
// Uploads); every 10 minutes the bot reads each channel's public RSS feed
// (no API key) and posts any new video to config.channels.announcements.
//
// youtube_seen is the dedupe: a video is claimed there (INSERT OR IGNORE)
// before it's posted, so overlapping ticks or a restart can't post it twice.
// Adding a channel seeds its current feed as seen, so the backlog isn't
// dumped into the channel, and anything older than MAX_AGE is never posted.

const FEED_URL = (channelId) => `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
const USER_AGENT = "CCN-Discord-Bot/1.0";
const MAX_AGE_MS = 48 * 3600e3;
const CHANNEL_ID_RE = /^UC[\w-]{22}$/;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(text) {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENTITIES[e]);
}

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1].trim()) : null;
};

// Pure: { title, entries: [{ videoId, title, published, link }] }, newest first
// as YouTube serves them.
function parseFeed(xml) {
  const head = xml.split("<entry>")[0];
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, body]) => {
    const videoId = tag(body, "yt:videoId");
    const href = body.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1];
    return {
      videoId,
      title: tag(body, "title") ?? "(untitled)",
      published: tag(body, "published"),
      link: href ? decode(href) : `https://www.youtube.com/watch?v=${videoId}`
    };
  });
  return { title: tag(head, "title"), entries: entries.filter((e) => e.videoId) };
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const fetchFeed = async (channelId) => parseFeed(await fetchText(FEED_URL(channelId)));

// Accepts a UC… id, a /channel/UC… URL, an @handle, or any channel URL.
// Returns the UC… id, or null.
async function resolveChannelId(input) {
  const raw = (input ?? "").trim();
  if (CHANNEL_ID_RE.test(raw)) return raw;
  const direct = raw.match(/\/channel\/(UC[\w-]{22})/);
  if (direct) return direct[1];

  let url;
  if (/^@[\w.-]+$/.test(raw)) url = `https://www.youtube.com/${raw}`;
  else if (/^(https?:\/\/)?(www\.|m\.)?youtube\.com\//i.test(raw)) url = raw.startsWith("http") ? raw : `https://${raw}`;
  else return null;

  const html = await fetchText(url);
  const id =
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)?.[1] ??
    html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ??
    html.match(/"channelId":"(UC[\w-]{22})"/)?.[1];
  return id ?? null;
}

const listChannels = () => db.prepare("SELECT * FROM youtube_channels ORDER BY label COLLATE NOCASE").all();

const seenStmt = db.prepare("INSERT OR IGNORE INTO youtube_seen (video_id, channel_id) VALUES (?, ?)");

// Marks every entry as seen without posting anything.
const seed = db.transaction((channelId, entries) => {
  for (const e of entries) seenStmt.run(e.videoId, channelId);
});

// Sync DB part of adding a channel. Returns false if it was already listed.
const saveChannel = db.transaction((channelId, label, addedBy, entries) => {
  const added = db.prepare("INSERT OR IGNORE INTO youtube_channels (channel_id, label, added_by) VALUES (?, ?, ?)").run(channelId, label, addedBy).changes === 1;
  seed(channelId, entries);
  return added;
});

// Network + DB: resolves, reads the feed, saves and seeds.
// Returns { channelId, label, added } or { error }.
async function addChannel(input, addedBy) {
  let channelId;
  try {
    channelId = await resolveChannelId(input);
  } catch (err) {
    return { error: `Couldn't reach YouTube to look that up (${err.message}).` };
  }
  if (!channelId) return { error: "That doesn't look like a YouTube channel. Paste a channel link, an @handle, or a UC… channel ID." };
  let feed;
  try {
    feed = await fetchFeed(channelId);
  } catch (err) {
    return { error: `Found channel ${channelId}, but couldn't read its uploads feed (${err.message}).` };
  }
  const label = (feed.title || channelId).slice(0, 100);
  const added = saveChannel(channelId, label, addedBy, feed.entries);
  return { channelId, label, added };
}

function removeChannel(channelId) {
  return db.prepare("DELETE FROM youtube_channels WHERE channel_id = ?").run(channelId).changes === 1;
}

const isFresh = (entry, now = Date.now()) => {
  const t = Date.parse(entry.published ?? "");
  return Number.isFinite(t) && now - t <= MAX_AGE_MS;
};

// Pure-ish (DB only): claims every unseen entry and returns the fresh ones
// that should be announced, oldest first.
function claimNew(channelId, entries, now = Date.now()) {
  const toPost = [];
  for (const e of [...entries].reverse()) {
    if (seenStmt.run(e.videoId, channelId).changes !== 1) continue;
    if (isFresh(e, now)) toPost.push(e);
  }
  return toPost;
}

const announcement = (label, entry) => `📺 **${label}** just uploaded: **${entry.title}**\n${entry.link}`;

async function pollUploads(client) {
  const channels = listChannels();
  if (!channels.length) return;
  if (!config.channels.announcements) {
    console.error("Uploads: channels.announcements isn't set, skipping.");
    return;
  }
  let target = null;
  for (const ch of channels) {
    let feed;
    try {
      feed = await fetchFeed(ch.channel_id);
    } catch (err) {
      console.error(`Uploads: couldn't read feed for ${ch.label} (${ch.channel_id}): ${err.message}`);
      continue;
    }
    const fresh = claimNew(ch.channel_id, feed.entries);
    if (!fresh.length) continue;
    target ??= await client.channels.fetch(config.channels.announcements).catch(() => null);
    if (!target) {
      console.error("Uploads: can't reach channels.announcements.");
      return;
    }
    for (const entry of fresh) {
      await target.send({ content: announcement(ch.label, entry), allowedMentions: { parse: [] } }).catch((err) => console.error(`Uploads: post failed for ${entry.videoId}:`, err.message));
    }
  }
}

module.exports = { parseFeed, resolveChannelId, fetchFeed, listChannels, seed, saveChannel, addChannel, removeChannel, isFresh, claimNew, announcement, pollUploads, MAX_AGE_MS };
