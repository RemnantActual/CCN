const { MessageFlags } = require("discord.js");
const config = require("../config");

const { TIER_ORDER } = config;

const TIER_LABELS = {
  randoms: "Randoms/Vetting",
  cognizants: "Cognizants",
  trustedFew: "Trusted Few",
  council: "All-Knowing Council"
};

function tierRoleIds() {
  return TIER_ORDER.map((tier) => config.roles[tier]);
}

// Resolves a guild member's highest-ranked tier based on the Discord roles they
// actually hold right now. Discord roles are the source of truth for permission
// checks, not any cached value in the database, so this must be checked
// server-side on every gated command rather than trusting client-supplied state.
//
// interaction.member is sometimes a full GuildMember (roles.cache is a
// Collection) and sometimes a raw APIInteractionGuildMember (roles is a plain
// string[]) if the guild wasn't yet cached when the interaction arrived —
// handle both shapes.
function memberHasRole(member, roleId) {
  if (!roleId) return false;
  if (member.roles?.cache) return member.roles.cache.has(roleId);
  if (Array.isArray(member.roles)) return member.roles.includes(roleId);
  return false;
}

// Explicit per-user grants from config.json "tierOverrides" ({ userId: tier }),
// for people who need a tier without holding its role. An override only ever
// raises a member's tier, never lowers it.
function overrideIndex(member) {
  const id = member.user?.id ?? member.id;
  const tier = id ? config.tierOverrides?.[id] : undefined;
  return tier ? TIER_ORDER.indexOf(tier) : -1;
}

function getMemberTier(member) {
  if (!member) return null;
  let highestIndex = overrideIndex(member);
  for (let i = 0; i < TIER_ORDER.length; i++) {
    const roleId = config.roles[TIER_ORDER[i]];
    if (memberHasRole(member, roleId)) {
      highestIndex = Math.max(highestIndex, i);
    }
  }
  return highestIndex === -1 ? null : TIER_ORDER[highestIndex];
}

function tierRank(tier) {
  return TIER_ORDER.indexOf(tier);
}

function hasMinimumTier(member, minTier) {
  const tier = getMemberTier(member);
  if (!tier) return false;
  return tierRank(tier) >= tierRank(minTier);
}

function isTrustedFewPlus(member) {
  return hasMinimumTier(member, "trustedFew");
}

function isCouncil(member) {
  return hasMinimumTier(member, "council");
}

// Call at the top of any gated command handler. Replies with an ephemeral
// denial and returns null if the invoking member doesn't meet minTier;
// otherwise returns the resolved tier string. Always re-checks live roles
// on the interaction's member, never relying on Discord's own command
// permission UI (which admins/mods can reconfigure independently of tier).
async function requireTier(interaction, minTier) {
  const tier = getMemberTier(interaction.member);
  if (!tier || tierRank(tier) < tierRank(minTier)) {
    await interaction.reply({
      content: `This command requires ${TIER_LABELS[minTier]} tier or higher.`,
      flags: MessageFlags.Ephemeral
    });
    return null;
  }
  return tier;
}

module.exports = {
  TIER_LABELS,
  tierRoleIds,
  getMemberTier,
  tierRank,
  hasMinimumTier,
  isTrustedFewPlus,
  isCouncil,
  requireTier
};
