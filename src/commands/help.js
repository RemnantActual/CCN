const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const { isTrustedFewPlus } = require("../lib/permissions");

// The GitHub Pages site built from site/ (see scripts/build-site.js).
const HANDBOOK_URL = "https://remnantactual.github.io/CCN/handbook.html";

const AGENT_COMMANDS = [
  "`/m` — everyday commands (User: Checkin, Status, Tokens, Cyberware, Task · Tools: Convert, Random, Dice · Ciphers: Pigpen, Binary, Cursed Text · Oracle: Tarot, Bible Verse, Revelation · Extras: SCP Lookup, Random Paper, Report a Bug/Issue) as buttons instead of separate commands",
  "`/ron` — log a Ready or Not mission run, or view recent history / the leaderboard / your own stats",
  "`/steal-emoji` (or right-click a message → Apps → Steal Emojis/Stickers/GIFs) — get custom emoji, stickers and GIFs as files",
  "`/help` — list commands available to you"
];

const ADMIN_COMMANDS = [
  "`/a` — admin actions (Checkins, Meetup, Rank, Warn, Vetting, Order, Tokens, Cyberware, and — Council only — Council Contact, Purge DMs, Purge Channel, Echo, Announcement, Site) as buttons instead of separate commands"
];

module.exports = {
  data: new SlashCommandBuilder().setName("help").setDescription("List available CCN commands"),

  async execute(interaction) {
    const lines = [...AGENT_COMMANDS];
    if (isTrustedFewPlus(interaction.member)) {
      lines.push("", "**Trusted Few+ only:**", ...ADMIN_COMMANDS);
    }
    // Angle brackets stop Discord from unfurling a preview card under the reply.
    lines.push("", `📖 Full handbook, tarot decks, verses and papers: <${HANDBOOK_URL}>`);
    return interaction.reply({ content: lines.join("\n"), flags: MessageFlags.Ephemeral });
  }
};
