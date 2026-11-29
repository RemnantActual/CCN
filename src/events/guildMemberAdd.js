const referrals = require("../lib/referrals");

module.exports = {
  name: "guildMemberAdd",
  async execute(member) {
    await referrals.onMemberAdd(member).catch((err) => console.error("guildMemberAdd error:", err));
  }
};
