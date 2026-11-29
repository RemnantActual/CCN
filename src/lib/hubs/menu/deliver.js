const { getState } = require("../pendingState");

// Shared end step for the oracle tools (Bible Verse, Tarot, Revelation),
// which are ephemeral by default but can be posted publicly via /m's
// `public` option (stashed in pendingState by menu.js). Callers must have
// already acked with interaction.update() -- see memory:
// ccn-bot-ack-before-network-io. An expired state (>10 min) falls back to
// ephemeral, the safe default.

function isPublic(interaction) {
  return Boolean(getState(interaction.message.id).public);
}

// Public: the launcher can't become public, so the result goes out as a
// separate followUp (same as Random/SCP) and the launcher just says "Posted.".
async function deliver(interaction, payload, publicPost) {
  if (!publicPost) return interaction.editReply({ content: "", ...payload });
  await interaction.followUp(payload);
  return interaction.editReply({ content: "Posted." });
}

module.exports = { isPublic, deliver };
