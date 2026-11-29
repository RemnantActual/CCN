const { ChannelType } = require("discord.js");
const { joinIfThread } = require("./threadJoin");

const hasImage = (message) => [...(message.attachments?.values() ?? [])].some((a) => a.contentType?.startsWith("image/"));

// Post an image: a message with at least one image attached, in the target channel.
module.exports = {
  key: "image",
  label: "Post an image",
  target: "channel",
  channelTypes: [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread],
  targetHint: "Channel or thread to post the image in...",
  describe: (target) => `Post an image in <#${target.channelId}> (attach it to your message).`,
  start: joinIfThread,
  events: {
    message: (order, message) => (message.channelId === order.target.channelId && hasImage(message) ? message.author.id : null)
  }
};
