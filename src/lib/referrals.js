const db = require("../db/db");
const config = require("../config");
const tokens = require("./tokens");
const orders = require("./orders/orders");
const { getMemberTier, tierRank, TIER_LABELS } = require("./permissions");

// Referral rewards and role dividers for new members.
//
// Discord doesn't say which invite a member used, so we keep a snapshot of
// every invite's use count and, on each join, re-fetch and see which one went
// up. Joins run one at a time so two close together can't misread each
// other's counts. Anything ambiguous is recorded with an unknown inviter,
// which never pays -- a wrong guess paying the wrong person is worse than
// paying nobody.
//
// Needs the GuildInvites intent and the bot role to have Manage Server
// (invite use counts) and Manage Roles above the dividers.

const MIN_ACCOUNT_AGE_MS = 7 * 24 * 3600e3;
const DELETED_INVITE_GRACE_MS = 60_000;

const snapshots = new Map(); // guildId -> Map<code, { uses, inviterId, maxUses }>
let joinQueue = Promise.resolve();

function toSnapshot(invites) {
  const map = new Map();
  for (const invite of invites.values()) {
    map.set(invite.code, {
      uses: invite.uses ?? 0,
      inviterId: invite.inviterId ?? invite.inviter?.id ?? null,
      inviterBot: invite.inviter?.bot ?? false,
      maxUses: invite.maxUses ?? 0
    });
  }
  return map;
}

async function takeSnapshot(guild) {
  try {
    const snap = toSnapshot(await guild.invites.fetch());
    snapshots.set(guild.id, snap);
    return snap;
  } catch (err) {
    console.error("Referrals: invite fetch failed (does the bot have Manage Server?):", err.message ?? err);
    return null;
  }
}

// Which invite was used, given the snapshot before and after a join. Returns
// the code, or null if it can't be told for sure.
function findUsedInvite(before, after) {
  const increased = [...after].filter(([code, inv]) => inv.uses > (before.get(code)?.uses ?? 0));
  if (increased.length === 1) return increased[0][0];
  if (increased.length > 1) return null;
  // A single-use (or last-use) invite is deleted the moment it's used.
  const vanished = [...before].filter(([code, inv]) => !after.has(code) && inv.maxUses > 0 && inv.uses === inv.maxUses - 1);
  return vanished.length === 1 ? vanished[0][0] : null;
}

function onInviteCreate(invite) {
  if (!invite.guild) return;
  const snap = snapshots.get(invite.guild.id) ?? new Map();
  snap.set(invite.code, {
    uses: invite.uses ?? 0,
    inviterId: invite.inviterId ?? invite.inviter?.id ?? null,
    inviterBot: invite.inviter?.bot ?? false,
    maxUses: invite.maxUses ?? 0
  });
  snapshots.set(invite.guild.id, snap);
}

// Kept for a minute rather than dropped at once: Discord can send the delete
// for a used-up single-use invite before the member's join event, and the
// join still needs to see it vanish.
function onInviteDelete(invite) {
  if (!invite.guild) return;
  const guildId = invite.guild.id;
  setTimeout(() => {
    const snap = snapshots.get(guildId);
    // Only drop it if no join has replaced the snapshot in the meantime.
    if (snap?.has(invite.code)) snap.delete(invite.code);
  }, DELETED_INVITE_GRACE_MS).unref?.();
}

// Inserts the referral row. Returns false if this person already had one
// (a rejoin), in which case nothing pays.
function recordJoin(inviteeId, inviterId, code) {
  return db.prepare("INSERT OR IGNORE INTO referrals (invitee_id, inviter_id, invite_code) VALUES (?, ?, ?)").run(inviteeId, inviterId, code).changes === 1;
}

// Milestones a member at this tier has passed, lowest first.
function milestonesFor(tier) {
  if (!tier) return [];
  const out = [];
  if (tierRank(tier) >= tierRank("cognizants")) out.push("cognizant");
  if (tierRank(tier) >= tierRank("trustedFew")) out.push("trusted");
  return out;
}

const MILESTONE_TEXT = {
  join: "joined Outer Heaven",
  cognizant: `reached **${TIER_LABELS.cognizants}**`,
  trusted: `reached **${TIER_LABELS.trustedFew}**`
};

async function notify(client, inviteeId, result) {
  const invitee = await client.users.fetch(inviteeId).catch(() => null);
  const name = invitee ? `**${invitee.username}**` : "Your recruit";
  const earned = tokens.formatAmounts(result.amounts);
  const inviter = await client.users.fetch(result.inviterId).catch(() => null);
  await inviter?.send(`🪙 Your recruit ${name} ${MILESTONE_TEXT[result.milestone]}. You earned ${earned}.`).catch(() => {});

  const channel = await client.channels.fetch(config.channels.tokenLog).catch(() => null);
  await channel
    ?.send({
      content: `🪙 Referral: <@${result.inviterId}> earned ${earned} — <@${inviteeId}> ${MILESTONE_TEXT[result.milestone]}.`,
      allowedMentions: { parse: [] }
    })
    .catch(() => {});
}

// Pays every milestone the member's current rank has passed and not yet paid.
async function checkPromotion(client, member) {
  if (member.user?.bot) return;
  for (const milestone of milestonesFor(getMemberTier(member))) {
    const result = tokens.rewardReferral(member.id, milestone);
    if (result) await notify(client, member.id, result);
  }
}

function dividerRoleIds() {
  return Object.values(config.dividerRoles ?? {}).filter(Boolean);
}

async function applyDividers(member) {
  if (member.user.bot) return;
  const missing = dividerRoleIds().filter((id) => !member.roles.cache.has(id));
  if (missing.length === 0) return;
  await member.roles.add(missing, "Role dividers").catch((err) => {
    console.error(`Dividers: could not add to ${member.user.tag} (Manage Roles / role order?):`, err.message ?? err);
  });
}

async function processJoin(member) {
  const guild = member.guild;
  const before = snapshots.get(guild.id);
  const after = await takeSnapshot(guild);
  const code = before && after ? findUsedInvite(before, after) : null;
  const invite = code ? (after.get(code) ?? before.get(code)) : null;

  let inviterId = invite?.inviterId ?? null;
  if (inviterId === member.id || invite?.inviterBot) inviterId = null;

  const isNew = recordJoin(member.id, inviterId, code);
  console.log(`Referrals: ${member.user.tag} joined via ${code ?? "unknown invite"}${inviterId ? ` from ${inviterId}` : ""}${isNew ? "" : " (rejoin)"}.`);
  if (!isNew || !inviterId) return;

  const accountAge = Date.now() - member.user.createdTimestamp;
  if (accountAge < MIN_ACCOUNT_AGE_MS) {
    console.log(`Referrals: ${member.user.tag}'s account is under 7 days old, no join reward.`);
    return;
  }
  const result = tokens.rewardReferral(member.id, "join");
  if (result) await notify(member.client, member.id, result);
  // A live "Recruit someone" order pays its reward on top of the referral
  // tokens above, as a separate payout (order_reward vs referral_join).
  await orders.handleEvent(member.client, "recruit", inviterId).catch((err) => console.error("Order recruit hook error:", err));
  await require("./quests/auto").handleQuestEvent(member.client, "recruit", inviterId).catch((err) => console.error("Quest recruit hook error:", err));
}

async function onMemberAdd(member) {
  if (member.guild.id !== process.env.GUILD_ID) return;
  // Dividers first, so a slow invite fetch never delays them.
  await applyDividers(member);
  if (member.user.bot) return;
  const run = joinQueue.then(() => processJoin(member));
  joinQueue = run.catch((err) => console.error(`Referrals: join handling failed for ${member.id}:`, err));
  return joinQueue;
}

async function init(client) {
  const guild = client.guilds.cache.get(process.env.GUILD_ID);
  if (!guild) return;
  await takeSnapshot(guild);

  // Uses cached members only -- no forced full fetch at startup.
  for (const member of guild.members.cache.values()) await applyDividers(member);

  // Promotions that happened while the bot was down.
  const pending = db
    .prepare("SELECT invitee_id FROM referrals WHERE inviter_id IS NOT NULL AND (cognizant_paid_at IS NULL OR trusted_paid_at IS NULL)")
    .all();
  for (const { invitee_id: id } of pending) {
    const member = guild.members.cache.get(id);
    if (member) await checkPromotion(client, member).catch((err) => console.error(`Referrals: catch-up failed for ${id}:`, err));
  }
}

// How many people this member brought in, and how far they've got. A milestone
// counts once it's been paid, so it never shows more than was earned.
function referralStats(inviterId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS joined, COUNT(cognizant_paid_at) AS cognizant, COUNT(trusted_paid_at) AS trusted
       FROM referrals WHERE inviter_id = ?`
    )
    .get(inviterId);
  return { joined: row.joined, cognizant: row.cognizant, trusted: row.trusted };
}

function formatReferralStats({ joined, cognizant, trusted }) {
  if (joined === 0) return "**Recruits:** none yet. Invite someone to earn tokens.";
  return `**Recruits:** ${joined} joined · ${cognizant} made ${TIER_LABELS.cognizants} · ${trusted} made ${TIER_LABELS.trustedFew}`;
}

module.exports = {
  MIN_ACCOUNT_AGE_MS,
  referralStats,
  formatReferralStats,
  init,
  onMemberAdd,
  onInviteCreate,
  onInviteDelete,
  checkPromotion,
  findUsedInvite,
  recordJoin,
  milestonesFor,
  processJoin,
  snapshots
};
