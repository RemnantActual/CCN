const { forwardReaction } = require("../lib/dmRelay");
const orders = require("../lib/orders/orders");
const questAuto = require("../lib/quests/auto");

module.exports = {
  name: "messageReactionAdd",
  // discord.js emits (reaction, user, details) for this event — `client` is
  // appended as a 4th arg by the loader in src/index.js.
  async execute(reaction, user, details, client) {
    if (user.bot) return;

    try {
      if (reaction.partial) await reaction.fetch().catch(() => {});
      if (reaction.message.partial) await reaction.message.fetch().catch(() => {});
      await forwardReaction(reaction, user, client, true);
      if (reaction.message.guildId === process.env.GUILD_ID) {
        await orders.handleEvent(client, "reaction", reaction, user);
        await questAuto.handleQuestEvent(client, "reaction", reaction, user);
      }
    } catch (err) {
      console.error("Reaction relay error:", err);
    }
  }
};
