const { AttachmentBuilder, StickerFormatType } = require("discord.js");

// Discord hard-caps a message at 10 attachments.
const MAX_ATTACHMENTS = 10;

// Matches every `<:name:id>` / `<a:name:id>` custom-emoji token in a string.
// Built-in Unicode emoji (e.g. 🔥) aren't custom-emoji tokens at all -- they're
// just text -- so they never match here and are silently skipped, since
// Discord doesn't host a CDN image for them the way it does for custom ones.
const CUSTOM_EMOJI_PATTERN = /<(a)?:(\w+):(\d+)>/g;

// Deduped by id (in first-seen order) -- the same emoji used twice in one
// message shouldn't produce two identical attachments.
function extractCustomEmojis(text) {
  if (!text) return [];
  const seen = new Set();
  const emojis = [];

  for (const match of text.matchAll(CUSTOM_EMOJI_PATTERN)) {
    const [, animatedFlag, name, id] = match;
    if (seen.has(id)) continue;
    seen.add(id);
    emojis.push({ name, id, animated: Boolean(animatedFlag) });
  }

  return emojis;
}

function emojiCdnUrl({ id, animated }) {
  return `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "png"}`;
}

// AttachmentBuilder accepts a remote URL directly and discord.js fetches it
// itself when the message is actually sent -- same pattern already used by
// src/lib/dmRelay.js's buildAttachments() for re-uploading message
// attachments, just pointed at the emoji CDN instead. The id is suffixed
// onto the filename so two same-named emoji from different servers can't
// collide in one reply.
function emojiAttachment(emoji) {
  const ext = emoji.animated ? "gif" : "png";
  return new AttachmentBuilder(emojiCdnUrl(emoji), { name: `${emoji.name}_${emoji.id}.${ext}` });
}

function safeName(name) {
  return String(name || "file").replace(/[^\w.-]+/g, "_").slice(0, 80);
}

function stickerExtension(format) {
  if (format === StickerFormatType.Lottie) return "json";
  if (format === StickerFormatType.GIF) return "gif";
  return "png"; // PNG and APNG -- an APNG is still a .png, just animated
}

function stickerItem(sticker) {
  const ext = stickerExtension(sticker.format);
  return {
    kind: "sticker",
    key: `sticker:${sticker.id}`,
    // discord.js's own getter knows which CDN host serves which format
    // (GIF stickers live on media.discordapp.net, the rest on cdn.).
    url: sticker.url || `https://media.discordapp.net/stickers/${sticker.id}.${ext}`,
    name: `${safeName(sticker.name)}_${sticker.id}.${ext}`,
    lottie: sticker.format === StickerFormatType.Lottie
  };
}

function basename(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "gif");
  } catch {
    return "gif";
  }
}

// Discord embeds Tenor/Giphy links as `gifv`, which only carries an .mp4 --
// both hosts serve the real .gif at a predictable sibling URL, so rewrite to
// that. Tenor encodes the format in the last 4 chars of the media id
// (AAPo = mp4, AAAC = gif). Anything unrecognised falls back to the mp4.
function gifUrlFromEmbed(embed) {
  const videoUrl = embed.video?.url;
  if (!videoUrl) return embed.thumbnail?.url || embed.url || null;

  if (/(^|\.)tenor\.com$/i.test(hostOf(videoUrl)) && /AAPo\//.test(videoUrl)) {
    return videoUrl.replace(/AAPo\//, "AAAC/").replace(/\.mp4(\?|$)/i, ".gif$1");
  }
  if (/(^|\.)giphy\.com$/i.test(hostOf(videoUrl))) {
    return videoUrl.replace(/\/[^/]+\.mp4(\?.*)?$/i, "/giphy.gif");
  }
  return videoUrl;
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function gifItem(url, fallbackUrl) {
  let name = safeName(basename(url));
  if (!/\.(gif|mp4)$/i.test(name)) name += url.toLowerCase().includes(".mp4") ? ".mp4" : ".gif";
  return { kind: "gif", key: `gif:${url}`, url, fallbackUrl, name };
}

// Everything stealable in one message: custom emoji (in the text and in
// its reactions), stickers, uploaded .gif attachments, and GIF embeds
// (Tenor/Giphy pickers, direct .gif links). Deduped, in that order.
function extractFromMessage(message) {
  const items = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };

  const emojis = extractCustomEmojis(message.content);
  for (const reaction of message.reactions?.cache?.values() ?? []) {
    const { id, name, animated } = reaction.emoji;
    if (id) emojis.push({ id, name: name || "emoji", animated: Boolean(animated) });
  }
  for (const emoji of emojis) {
    push({
      kind: "emoji",
      key: `emoji:${emoji.id}`,
      url: emojiCdnUrl(emoji),
      name: `${safeName(emoji.name)}_${emoji.id}.${emoji.animated ? "gif" : "png"}`
    });
  }

  for (const sticker of message.stickers?.values() ?? []) push(stickerItem(sticker));

  for (const attachment of message.attachments?.values() ?? []) {
    const isGif = attachment.contentType === "image/gif" || /\.gif$/i.test(attachment.name || "");
    if (isGif) push({ kind: "gif", key: `gif:${attachment.url}`, url: attachment.url, name: safeName(attachment.name || "image.gif") });
  }

  for (const embed of message.embeds ?? []) {
    const type = embed.data?.type;
    if (type === "gifv") {
      const url = gifUrlFromEmbed(embed);
      if (url) push(gifItem(url, embed.video?.url !== url ? embed.video?.url : undefined));
    } else if (type === "image" && /\.gif(\?|$)/i.test(embed.url || "")) {
      push(gifItem(embed.url));
    }
  }

  return items;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function summarize(items) {
  const count = (kind) => items.filter((i) => i.kind === kind).length;
  const parts = [];
  if (count("emoji")) parts.push(`${count("emoji")} emoji`);
  if (count("sticker")) parts.push(plural(count("sticker"), "sticker"));
  if (count("gif")) parts.push(plural(count("gif"), "GIF"));
  return parts.join(", ");
}

// Builds the editReply payload. Caller must already have deferred -- discord.js
// downloads every remote attachment before it sends, which can easily blow
// the 3-second first-response window (see memory: ccn-bot-ack-before-network-io).
function buildStealReply(items) {
  const shown = items.slice(0, MAX_ATTACHMENTS);
  let content =
    items.length > MAX_ATTACHMENTS
      ? `Found ${summarize(items)} — showing the first ${MAX_ATTACHMENTS} (Discord's per-message attachment limit):`
      : `Found ${summarize(items)}:`;
  if (shown.some((i) => i.lottie)) {
    content += "\n-# `.json` stickers are Lottie vector animations — they only work re-uploaded as a sticker, not as an image.";
  }
  return { content, files: shown.map((i) => new AttachmentBuilder(i.url, { name: i.name })) };
}

// Used when sending with files fails (a rewritten GIF URL 404s, or a big mp4
// is over the upload limit) -- hand back plain links so the user still gets
// something.
function buildLinkReply(items) {
  const lines = items.map((i) => `• [${i.name}](<${i.url}>)${i.fallbackUrl ? ` ([mp4](<${i.fallbackUrl}>))` : ""}`);
  let content = `Found ${summarize(items)}, but couldn't attach them — here are the links:\n${lines.join("\n")}`;
  if (content.length > 2000) content = content.slice(0, 1990) + "\n…";
  return { content, files: [] };
}

// Shared by the context-menu and slash commands: defer is the caller's job,
// this just picks the payload and falls back to links on a failed send.
async function replyWithLoot(interaction, items, emptyMessage) {
  if (items.length === 0) return interaction.editReply({ content: emptyMessage });
  try {
    await interaction.editReply(buildStealReply(items));
  } catch (err) {
    console.error("Steal: attachment send failed, falling back to links:", err.message);
    await interaction.editReply(buildLinkReply(items)).catch(() => {});
  }
}

module.exports = {
  MAX_ATTACHMENTS,
  extractCustomEmojis,
  emojiCdnUrl,
  emojiAttachment,
  gifUrlFromEmbed,
  extractFromMessage,
  buildStealReply,
  buildLinkReply,
  replyWithLoot
};
