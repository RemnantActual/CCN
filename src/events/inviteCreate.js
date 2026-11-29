const referrals = require("../lib/referrals");

module.exports = {
  name: "inviteCreate",
  execute(invite) {
    referrals.onInviteCreate(invite);
  }
};
