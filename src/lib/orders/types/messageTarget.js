// Shared target handling for order types that point at one message (poll,
// react): the admin pastes a message link into a modal.

const LINK_RE = /discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)/;

// Sync: pulls the ids out of a link, or returns null.
function parseLink(text) {
  const m = LINK_RE.exec(text ?? "");
  return m ? { guildId: m[1], channelId: m[2], messageId: m[3] } : null;
}

const link = (t) => `https://discord.com/channels/${t.guildId}/${t.channelId}/${t.messageId}`;

// Async (call after acking): fetches the message so a typo'd link is caught
// before the order goes out. Returns { message } or { error }.
async function fetchTarget(client, target) {
  if (target.guildId !== process.env.GUILD_ID) return { error: "That message isn't in this server." };
  const channel = await client.channels.fetch(target.channelId).catch(() => null);
  const message = channel?.isTextBased() ? await channel.messages.fetch(target.messageId).catch(() => null) : null;
  if (!message) return { error: "I couldn't find that message (or I can't see its channel)." };
  return { message };
}

module.exports = { parseLink, link, fetchTarget };
