const referrals = require("../lib/referrals");

const INTAKE_DM =
  "Welcome to **Outer Heaven [Remnant Division]**. Everyone starts in Vetting, and your first step out is the intake: run `/m` → **Intake** (here in DMs or in the server). Your answers save as you go.";

module.exports = {
  name: "guildMemberAdd",
  async execute(member) {
    await referrals.onMemberAdd(member).catch((err) => console.error("guildMemberAdd error:", err));
    if (member.user.bot || member.guild.id !== process.env.GUILD_ID) return;
    await member.send(INTAKE_DM).catch(() => {}); // closed DMs
  }
};
