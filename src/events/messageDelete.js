const { forwardDeletion } = require("../lib/dmRelay");

module.exports = {
  name: "messageDelete",
  async execute(message, client) {
    try {
      console.log(`messageDelete fired: message ${message.id} in channel ${message.channelId}`);
      // A deleted message can't be re-fetched from Discord, but a partial here
      // still carries the id/channelId we need to look up the relay mapping.
      await forwardDeletion(message, client);
    } catch (err) {
      console.error("Deletion relay error:", err);
    }
  }
};
