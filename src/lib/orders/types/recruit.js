// Recruit someone: a new member joins through your invite while the order is
// live. Fired from referrals.processJoin with the same rules as referral
// rewards (known inviter, first-ever join, account 7+ days old), and paid on
// top of the normal referral tokens, never instead of them.
module.exports = {
  key: "recruit",
  label: "Recruit someone",
  target: "none",
  describe: () => "Bring someone new into the server with your invite link (their Discord account has to be at least 7 days old).",
  events: {
    recruit: (order, inviterId) => inviterId
  }
};
