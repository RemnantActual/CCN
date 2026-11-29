const { ChannelType, ThreadAutoArchiveDuration } = require("discord.js");
const { joinIfThread } = require("./threadJoin");

// Reply in a thread/channel: any message there counts. The thread is either
// an existing one or one the bot opens at the moment the order goes live.

// Pure: the admin's "create a thread" modal input -> { spec } or { error }.
function parseCreate({ name, message }) {
  const n = (name ?? "").trim();
  if (!n) return { error: "The thread needs a name." };
  if (n.length > 100) return { error: "Thread names can be at most 100 characters." };
  return { spec: { name: n, message: (message ?? "").trim() || null } };
}

module.exports = {
  key: "reply",
  label: "Reply in a thread/channel",
  target: "channel",
  channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread],
  targetHint: "Channel or thread to reply in...",
  createLabel: "Create a new thread",
  existingLabel: "Use an existing channel/thread",
  createChannelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
  createFields: [
    { id: "name", label: "Thread name", style: "short", max: 100, required: true },
    { id: "message", label: "Opening message (optional)", style: "paragraph", max: 2000, required: false }
  ],
  parseCreate,
  // Network I/O, called after acking at Post time. Throws on failure. The bot
  // creates the thread, so it's already a member and sees every message; its
  // own opening message doesn't count (messageCreate skips bots).
  async create(client, channelId, spec) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.threads) throw new Error(`I can't open threads in <#${channelId}>.`);
    const thread = await channel.threads
      .create({ name: spec.name, autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek, reason: "Order thread" })
      .catch((err) => {
        throw new Error(`Couldn't open a thread in <#${channelId}> (does the bot have Create Public Threads there?): ${err.message}`);
      });
    if (spec.message) await thread.send(spec.message).catch(() => {});
    return { channelId: thread.id, name: spec.name };
  },
  describe: (target) =>
    target.pending ? `Post in a new thread **${target.create.name}** in <#${target.channelId}>.` : `Post a message in <#${target.channelId}>.`,
  start: joinIfThread,
  events: {
    message: (order, message) => (message.channelId === order.target.channelId ? message.author.id : null)
  }
};
