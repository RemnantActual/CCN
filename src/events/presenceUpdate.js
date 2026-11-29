const { autoTagFromActivities } = require("../lib/gameTags");
const orders = require("../lib/orders/orders");
const questAuto = require("../lib/quests/auto");

module.exports = {
  name: "presenceUpdate",
  async execute(oldPresence, newPresence, client) {
    if (!newPresence?.activities?.length) return;
    if (newPresence.member?.user?.bot) return;

    // "Play a game" orders. Fire-and-forget, like the order hook in messageCreate.
    if (newPresence.guild?.id === process.env.GUILD_ID) {
      orders.handleEvent(client, "presence", newPresence.userId, newPresence.activities).catch((err) => console.error("Order presence hook error:", err));
      questAuto.handleQuestEvent(client, "presence", newPresence.userId, newPresence.activities).catch((err) => console.error("Quest presence hook error:", err));
    }

    await autoTagFromActivities(client, newPresence.userId, newPresence.activities).catch((err) => {
      console.error("Game tags: failed to process presence update:", err);
    });
  }
};
