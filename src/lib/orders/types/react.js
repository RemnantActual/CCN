const { parseLink, link, fetchTarget } = require("./messageTarget");

// React to a message. Any emoji counts.
module.exports = {
  key: "react",
  label: "React to a message",
  target: "message",
  targetHint: "Link to the message (right-click it → Copy Message Link)",
  parseTarget: parseLink,
  async validate(client, target) {
    return (await fetchTarget(client, target)).error ?? null;
  },
  describe: (target) => `React to [this message](${link(target)}) (any emoji).`,
  events: {
    reaction: (order, reaction, user) => (reaction.message.id === order.target.messageId ? user.id : null)
  }
};
