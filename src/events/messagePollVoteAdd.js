const orders = require("../lib/orders/orders");

module.exports = {
  name: "messagePollVoteAdd",
  // discord.js emits (pollAnswer, userId) for this event — `client` is
  // appended as a 3rd arg by the loader in src/index.js.
  async execute(answer, userId, client) {
    try {
      if (answer.poll?.message?.guildId !== process.env.GUILD_ID) return;
      const user = await client.users.fetch(userId).catch(() => null);
      if (!user || user.bot) return;
      await orders.handleEvent(client, "pollVote", answer, userId);
    } catch (err) {
      console.error("Order poll hook error:", err);
    }
  }
};
