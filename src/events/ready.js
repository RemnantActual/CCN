const { startScheduler } = require("../lib/scheduler");
const { autoTagFromActivities } = require("../lib/gameTags");
const orders = require("../lib/orders/orders");
const referrals = require("../lib/referrals");
const questBoard = require("../lib/quests/board");
const warMailbox = require("../lib/warMailbox");

// Best-effort only: sweeps whatever guild members/presences are already
// cached at startup so someone already mid-game when the bot restarts gets
// tagged immediately, rather than waiting on their next presence change
// (which could be a while for an AFK/idle player). Members not yet cached
// are simply skipped -- no explicit fetch-and-wait added.
async function backfillPresenceGameTags(client) {
  const guild = client.guilds.cache.get(process.env.GUILD_ID);
  if (!guild) return;

  for (const member of guild.members.cache.values()) {
    const activities = member.presence?.activities;
    if (!activities?.length || member.user.bot) continue;

    await autoTagFromActivities(client, member.id, activities).catch((err) => {
      console.error(`Game tags: backfill failed for ${member.id}:`, err);
    });
  }
}

module.exports = {
  name: "clientReady",
  once: true,
  async execute(client) {
    console.log(`Logged in as ${client.user.tag}.`);
    console.log(`Intents bitfield: ${client.options.intents.bitfield} (${client.options.intents.toArray().join(", ")})`);
    startScheduler(client);
    warMailbox.start(client).catch((err) => console.error("War map mailbox failed to start:", err)); // while config war.mailChannel is set
    // Re-run the active order's start hook (e.g. rejoin a reply order's thread).
    const active = orders.getActiveOrder();
    if (active) {
      const warning = await orders.startOrder(client, active);
      if (warning) console.warn(`Order #${active.id}: ${warning}`);
    }
    // Redraw the quest board (or post it, if it's missing).
    await questBoard.refreshBoard(client);
    // Re-run open auto quests' start hooks (e.g. rejoin a target thread).
    await require("../lib/quests/auto").startAll(client);
    // Invite snapshot, divider backfill, and referral catch-up.
    await referrals.init(client).catch((err) => console.error("Referrals init failed:", err));
    await backfillPresenceGameTags(client);
  }
};
