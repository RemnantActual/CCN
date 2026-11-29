// A full member fetch goes over the gateway (opcode 8), which Discord
// rate-limits per guild and which times out when DNS is flaky. Reuse a recent
// fetch, and on failure fall back to whatever members are already cached.
const MEMBER_FETCH_TTL_MS = 60_000;
const lastFullFetch = new Map(); // guildId -> timestamp

async function fetchAllMembers(guild, logLabel = "Member fetch") {
  const last = lastFullFetch.get(guild.id) ?? 0;
  if (Date.now() - last < MEMBER_FETCH_TTL_MS && guild.members.cache.size > 0) {
    return guild.members.cache;
  }
  try {
    const members = await guild.members.fetch({ time: 20_000 });
    lastFullFetch.set(guild.id, Date.now());
    return members;
  } catch (err) {
    console.error(`${logLabel}: member fetch failed, falling back to cache:`, err);
    return guild.members.cache.size > 0 ? guild.members.cache : null;
  }
}

async function resolveGuild(interaction) {
  return interaction.guild ?? (await interaction.client.guilds.fetch(interaction.guildId).catch(() => null));
}

module.exports = { fetchAllMembers, resolveGuild };
