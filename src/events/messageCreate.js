const { ChannelType } = require("discord.js");
const { forwardDmToThread, forwardThreadReplyToDm } = require("../lib/dmRelay");
const orders = require("../lib/orders/orders");
const questAuto = require("../lib/quests/auto");
const war = require("../lib/war");
const warMailbox = require("../lib/warMailbox");

module.exports = {
  name: "messageCreate",
  async execute(message) {
    // The war map's requests come in through its webhook (lib/warMailbox.js).
    if (warMailbox.isMailbox(message)) return warMailbox.onMessage(message).catch((err) => console.error("War map mailbox error:", err));
    if (message.author.bot) return;

    // Orders: a reply in an active order's target channel. Fire-and-forget
    // and NOT an early return -- the DM/thread relay below must still run for
    // the same message.
    if (message.guildId === process.env.GUILD_ID) {
      war.countChat(); // the war's chat earnings, sent once the hour is over
      orders.handleEvent(message.client, "message", message).catch((err) => console.error("Order message hook error:", err));
      questAuto.handleQuestEvent(message.client, "message", message).catch((err) => console.error("Quest message hook error:", err));
    }

    try {
      if (message.channel.type === ChannelType.DM) {
        await forwardDmToThread(message.client, message);
      } else if (message.channel.isThread?.()) {
        await forwardThreadReplyToDm(message);
      }
    } catch (err) {
      console.error("DM relay error:", err);
    }
  }
};
