const { ActivityType } = require("discord.js");
const { matchGameTag } = require("../../gameTags");

const playing = (activities, game) => (activities ?? []).some((a) => a.type === ActivityType.Playing && matchGameTag(a.name) === game);

// Play a game: Discord shows the member playing the chosen game (from
// config.gameTags, matched the same way as auto game tags). Caught live on
// presence changes, and by the per-minute sweep for anyone already in-game.
module.exports = {
  key: "game",
  label: "Play a game",
  target: "game",
  describe: (target) => `Play **${target.game}** (Discord has to show it as your activity).`,
  events: {
    presence: (order, userId, activities) => (playing(activities, order.target.game) ? userId : null)
  },
  matchingMembers(client, order) {
    const guild = client.guilds?.cache.get(process.env.GUILD_ID);
    if (!guild) return [];
    return [...guild.members.cache.values()].filter((m) => !m.user.bot && playing(m.presence?.activities, order.target.game)).map((m) => m.id);
  }
};
