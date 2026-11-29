const { ChannelType } = require("discord.js");

// Join voice for X minutes. Time is counted by the per-minute order sweep
// (one minute per tick spent in the channel), cumulative across leaving and
// rejoining, so a bot restart only loses the minute in progress.
module.exports = {
  key: "voice",
  label: "Join voice for X minutes",
  target: "channel",
  channelTypes: [ChannelType.GuildVoice, ChannelType.GuildStageVoice],
  targetHint: "Voice channel to join...",
  minuteChoices: [5, 10, 15, 30, 60],
  describe: (target) => `Spend **${target.minutes} minutes** in <#${target.channelId}> (doesn't have to be in one go).`,
  // Members currently in the channel, for the sweep to credit a minute each.
  presentMembers(client, order) {
    const channel = client.channels.cache.get(order.target.channelId);
    return channel?.members ? [...channel.members.values()].filter((m) => !m.user.bot).map((m) => m.id) : [];
  }
};
