const referrals = require("../lib/referrals");

module.exports = {
  name: "inviteDelete",
  execute(invite) {
    referrals.onInviteDelete(invite);
  }
};
