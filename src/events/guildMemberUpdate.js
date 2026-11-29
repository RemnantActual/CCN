const referrals = require("../lib/referrals");

// Pays referral milestones on promotion, whether it came from /a Rank or a
// role change made by hand in Discord. Doesn't look at oldMember (it can be
// partial); the referrals table's paid-at columns stop double payouts.
module.exports = {
  name: "guildMemberUpdate",
  async execute(oldMember, newMember, client) {
    if (newMember.guild.id !== process.env.GUILD_ID) return;
    await referrals.checkPromotion(client, newMember).catch((err) => console.error("Referral promotion check error:", err));
  }
};
