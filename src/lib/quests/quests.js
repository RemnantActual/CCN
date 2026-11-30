const db = require("../../db/db");
const config = require("../../config");
const tokens = require("../tokens");
const { hasMinimumTier, getMemberTier, TIER_LABELS } = require("../permissions");
const { getType } = require("../orders/types");
const { deadlineAt } = require("../deadlines");

// Quest board engine. No Discord calls in here: every function is
// synchronous better-sqlite3, so handlers can use it before their first ack.
//
// Two kinds share one table:
// - quest:  admin-made, gated by rank (config.quests.ranks maps a rank to the
//           minimum tier). Any number of members can complete it; each is
//           paid once. It carries an order type (src/lib/orders/types): a
//           'manual' quest is completed by proof that Trusted Few+ approve;
//           any other type completes automatically (see auto.js).
// - bounty: member-made. The poster's tokens are taken into escrow when it's
//           posted. The first claim the poster approves is paid from that
//           escrow and closes it; cancel or expiry refunds the poster.
// Every escrow move is in the same transaction as the status change that
// causes it, so a bounty can never pay out twice or refund after paying.
//
// Members Accept first (a quest_claims row, status 'accepted'). From there:
// proof -> 'pending' -> 'approved' (paid) or 'denied' (can resubmit), or, for
// an automatic quest, the matching activity moves 'accepted' -> 'approved'.
// Only accepted members are ever auto-completed.

const RANKS = ["S", "A", "B", "C", "D"];
const rankTier = (rank) => config.quests?.ranks?.[rank] ?? "randoms";
const maxOpenBounties = () => config.quests?.maxOpenBountiesPerMember ?? 3;

const MAX_TITLE = 80;
const MAX_DESCRIPTION = 1000;

class EscrowShort extends Error {}

function hydrate(row) {
  return row ? { ...row, reward: JSON.parse(row.reward), target: JSON.parse(row.target ?? "{}") } : null;
}

// Automatic: completed by detected activity, not proof. Bounties never are.
const isAuto = (quest) => quest.kind === "quest" && !!getType(quest.type) && !getType(quest.type).claimable;

// What the member has to do, in the order type's own words ("" for manual,
// where the quest's description already says it).
const howTo = (quest) => (isAuto(quest) ? getType(quest.type).describe(quest.target) : "");

const getQuest = (id) => hydrate(db.prepare("SELECT * FROM quests WHERE id = ?").get(id));

const isPastDeadline = (quest) => !!quest.deadline_at && new Date(quest.deadline_at + "Z").getTime() <= Date.now();

// Open and not yet past its deadline (the sweep may not have caught it yet).
function listOpen() {
  return db
    .prepare("SELECT * FROM quests WHERE status = 'open' ORDER BY kind DESC, id")
    .all()
    .map(hydrate)
    .filter((q) => !isPastDeadline(q));
}

const listOpenBountiesBy = (posterId) =>
  db.prepare("SELECT * FROM quests WHERE kind = 'bounty' AND status = 'open' AND poster_id = ? ORDER BY id").all(posterId).map(hydrate);

const hasReward = (reward) => Object.values(reward ?? {}).some((n) => n > 0);

// Sync: validates the free-text parts of a quest or bounty. Returns
// { title, description } or { error }.
function parseDetails({ title, description }) {
  const t = (title ?? "").trim();
  const d = (description ?? "").trim();
  if (!t) return { error: "It needs a title." };
  if (t.length > MAX_TITLE) return { error: `Keep the title under ${MAX_TITLE} characters.` };
  if (!d) return { error: "It needs a description of what to do." };
  if (d.length > MAX_DESCRIPTION) return { error: `Keep the description under ${MAX_DESCRIPTION} characters.` };
  return { title: t, description: d };
}

const insertStmt = db.prepare(
  `INSERT INTO quests (kind, type, target, title, description, rank, reward, poster_id, deadline_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
);

// deadlineMs: how long it stays open (0 = no deadline), as in src/lib/deadlines.js.
function createQuest({ title, description, rank, reward, deadlineMs = 0, posterId, type = "manual", target = {} }) {
  if (!RANKS.includes(rank)) throw new Error(`Unknown rank: ${rank}`);
  if (!hasReward(reward)) throw new Error("A quest needs a reward.");
  if (!getType(type)) throw new Error(`Unknown quest type: ${type}`);
  const { lastInsertRowid } = insertStmt.run("quest", type, JSON.stringify(target), title, description, rank, JSON.stringify(reward), posterId, deadlineAt(deadlineMs));
  return getQuest(lastInsertRowid);
}

// Takes the reward into escrow and posts the bounty, or neither.
// Returns { quest } or { error }.
function createBounty({ title, description, reward, deadlineMs = 0, posterId }) {
  if (!hasReward(reward)) return { error: "A bounty needs a reward." };
  if (listOpenBountiesBy(posterId).length >= maxOpenBounties()) {
    return { error: `You already have ${maxOpenBounties()} open bounties. Close or cancel one first.` };
  }
  try {
    const id = db.transaction(() => {
      const { lastInsertRowid } = insertStmt.run("bounty", "manual", "{}", title, description, null, JSON.stringify(reward), posterId, deadlineAt(deadlineMs));
      if (!tokens.spend(posterId, reward, { reason: "bounty_escrow", actorId: posterId, ref: String(lastInsertRowid) })) throw new EscrowShort();
      return lastInsertRowid;
    })();
    return { quest: getQuest(id) };
  } catch (err) {
    if (err instanceof EscrowShort) return { error: "You don't have enough tokens for that reward." };
    throw err;
  }
}

const claimRow = (questId, userId) => db.prepare("SELECT status FROM quest_claims WHERE quest_id = ? AND discord_id = ?").get(questId, userId);

// Sync: the checks every action shares (open, not your own bounty, a server
// member of the right rank). member is the live guild member: roles are
// re-checked every time, never cached.
function baseProblem(quest, userId, member) {
  if (!quest) return "That quest doesn't exist.";
  if (quest.status !== "open" || isPastDeadline(quest)) return "That one is already closed.";
  if (quest.kind === "bounty" && quest.poster_id === userId) return "You can't take your own bounty.";
  if (!member || !getMemberTier(member)) return "Only server members can take quests.";
  if (quest.kind === "quest" && !hasMinimumTier(member, rankTier(quest.rank))) {
    return `Rank ${quest.rank} quests are for ${TIER_LABELS[rankTier(quest.rank)]} and up.`;
  }
  return null;
}

const STATUS_PROBLEMS = {
  accepted: "You've already accepted this one.",
  denied: "You've already accepted this one.",
  pending: "Your proof is already waiting for review.",
  approved: "You've already completed this one."
};

// Sync: why this member can't accept right now, or null.
function acceptProblem(quest, userId, member) {
  const base = baseProblem(quest, userId, member);
  if (base) return base;
  const row = claimRow(quest.id, userId);
  return row ? STATUS_PROBLEMS[row.status] : null;
}

// Returns { ok } or { error }.
function accept(questId, userId, member) {
  const problem = acceptProblem(getQuest(questId), userId, member);
  if (problem) return { error: problem };
  const changed = db.prepare("INSERT OR IGNORE INTO quest_claims (quest_id, discord_id, status) VALUES (?, ?, 'accepted')").run(questId, userId).changes;
  return changed === 1 ? { ok: true } : { error: STATUS_PROBLEMS.accepted };
}

// Gives the quest back. Only before proof is in; returns true if dropped.
const drop = db.transaction((questId, userId) => {
  const changed = db.prepare("DELETE FROM quest_claims WHERE quest_id = ? AND discord_id = ? AND status IN ('accepted', 'denied')").run(questId, userId).changes;
  if (changed) db.prepare("DELETE FROM quest_voice_progress WHERE quest_id = ? AND discord_id = ?").run(questId, userId);
  return changed === 1;
});

// Sync: why this member can't submit proof right now, or null.
function claimProblem(quest, userId, member) {
  const base = baseProblem(quest, userId, member);
  if (base) return base;
  if (isAuto(quest)) return "This one completes automatically once you've done it.";
  const row = claimRow(quest.id, userId);
  if (!row) return "Accept it first.";
  if (row.status === "pending" || row.status === "approved") return STATUS_PROBLEMS[row.status];
  return null;
}

// Moves an accepted (or denied) claim to pending with the proof.
// Returns { ok } or { error }.
function openClaim(questId, userId, note, member) {
  const problem = claimProblem(getQuest(questId), userId, member);
  if (problem) return { error: problem };
  const changed = db
    .prepare(
      `UPDATE quest_claims SET note = ?, status = 'pending', reviewed_by = NULL, alert_message_id = NULL, created_at = datetime('now')
       WHERE quest_id = ? AND discord_id = ? AND status IN ('accepted', 'denied')`
    )
    .run(note || null, questId, userId).changes;
  return changed === 1 ? { ok: true } : { error: STATUS_PROBLEMS.pending };
}

// Automatic completion for an accepted member. Returns true only the first
// time, and only while the quest is open.
const completeAuto = db.transaction((questId, userId) => {
  const quest = getQuest(questId);
  if (!quest || quest.status !== "open" || isPastDeadline(quest) || !isAuto(quest)) return false;
  const changed = db.prepare("UPDATE quest_claims SET status = 'approved' WHERE quest_id = ? AND discord_id = ? AND status = 'accepted'").run(questId, userId).changes;
  if (changed !== 1) return false;
  tokens.grantMany(userId, quest.reward, { reason: "quest_reward", actorId: null, ref: String(questId) });
  return true;
});

const acceptedMembers = (questId) => db.prepare("SELECT discord_id FROM quest_claims WHERE quest_id = ? AND status = 'accepted'").all(questId).map((r) => r.discord_id);

const listOpenAuto = () => listOpen().filter(isAuto);

// One more minute in a voice quest's channel. Returns the running total.
const creditVoiceMinute = (questId, userId) =>
  db
    .prepare(
      "INSERT INTO quest_voice_progress (quest_id, discord_id, minutes) VALUES (?, ?, 1) ON CONFLICT(quest_id, discord_id) DO UPDATE SET minutes = minutes + 1 RETURNING minutes"
    )
    .get(questId, userId).minutes;

const voiceMinutes = (questId, userId) => db.prepare("SELECT minutes FROM quest_voice_progress WHERE quest_id = ? AND discord_id = ?").get(questId, userId)?.minutes ?? 0;

// Open quests this member has taken on and not finished.
const myActive = (userId) =>
  db
    .prepare("SELECT q.*, c.status AS my_status FROM quests q JOIN quest_claims c ON c.quest_id = q.id WHERE c.discord_id = ? AND q.status = 'open' AND c.status != 'approved' ORDER BY q.id")
    .all(userId)
    .map((r) => ({ ...hydrate(r), my_status: r.my_status }));

// Sync: may this reviewer decide claims on this quest? Quests: Trusted Few+.
// Bounties: the poster, or Council (member may be null in a DM).
function canReview(quest, reviewerId, member) {
  if (!quest) return false;
  if (quest.kind === "bounty") return quest.poster_id === reviewerId || (!!member && hasMinimumTier(member, "council"));
  return !!member && hasMinimumTier(member, "trustedFew");
}

// Approves or denies a pending claim, atomically. Returns
// { status, paid, quest } on success, or { error }.
const reviewClaim = db.transaction((questId, userId, approve, reviewerId) => {
  const quest = getQuest(questId);
  if (!quest) return { error: "That quest doesn't exist any more." };
  const claim = db.prepare("SELECT status FROM quest_claims WHERE quest_id = ? AND discord_id = ?").get(questId, userId);
  if (claim?.status !== "pending") return { error: "Already reviewed." };
  if (approve && quest.kind === "bounty" && quest.status !== "open") return { error: `That bounty is already ${quest.status}, so it can't pay out.` };

  db.prepare("UPDATE quest_claims SET status = ?, reviewed_by = ? WHERE quest_id = ? AND discord_id = ?").run(
    approve ? "approved" : "denied",
    reviewerId,
    questId,
    userId
  );
  if (!approve) return { status: "denied", paid: false, quest };

  const ref = String(questId);
  if (quest.kind === "bounty") {
    const closed = db
      .prepare("UPDATE quests SET status = 'closed', winner_id = ?, closed_at = datetime('now'), closed_by = ? WHERE id = ? AND status = 'open'")
      .run(userId, reviewerId, questId).changes;
    if (closed !== 1) throw new Error(`Bounty #${questId} changed mid-review.`);
    tokens.grantMany(userId, quest.reward, { reason: "bounty_payout", actorId: reviewerId, ref });
  } else {
    tokens.grantMany(userId, quest.reward, { reason: "quest_reward", actorId: reviewerId, ref });
  }
  return { status: "approved", paid: true, quest: getQuest(questId) };
});

// Closes an open quest or bounty as 'cancelled' or 'expired', refunding a
// bounty's escrow to its poster. Returns the closed quest, or null if it
// wasn't open (so a double press or a racing sweep is a no-op).
const closeQuest = db.transaction((questId, status, actorId) => {
  const changed = db
    .prepare("UPDATE quests SET status = ?, closed_at = datetime('now'), closed_by = ? WHERE id = ? AND status = 'open'")
    .run(status, actorId ?? null, questId).changes;
  if (changed !== 1) return null;
  const quest = getQuest(questId);
  if (quest.kind === "bounty") tokens.grantMany(quest.poster_id, quest.reward, { reason: "bounty_refund", actorId: actorId ?? null, ref: String(questId) });
  return quest;
});

const cancel = (questId, actorId) => closeQuest(questId, "cancelled", actorId);

// Expires everything past its deadline. Returns the quests it closed.
function expireDue() {
  const due = db.prepare("SELECT id FROM quests WHERE status = 'open' AND deadline_at IS NOT NULL AND deadline_at <= datetime('now')").all();
  return due.map(({ id }) => closeQuest(id, "expired", null)).filter(Boolean);
}

const pendingClaimCount = (questId) => db.prepare("SELECT COUNT(*) AS n FROM quest_claims WHERE quest_id = ? AND status = 'pending'").get(questId).n;
const memberStatus = (questId, userId) => claimRow(questId, userId)?.status ?? null;
const takerCount = (questId) => db.prepare("SELECT COUNT(*) AS n FROM quest_claims WHERE quest_id = ? AND status IN ('accepted', 'pending', 'denied')").get(questId).n;
const completerCount = (questId) => db.prepare("SELECT COUNT(*) AS n FROM quest_claims WHERE quest_id = ? AND status = 'approved'").get(questId).n;
// Everyone who has accepted a quest, oldest first, with their claim status.
const enrollees = (questId) =>
  db.prepare("SELECT discord_id, status FROM quest_claims WHERE quest_id = ? ORDER BY created_at, rowid").all(questId);

module.exports = {
  RANKS,
  rankTier,
  maxOpenBounties,
  MAX_TITLE,
  MAX_DESCRIPTION,
  getQuest,
  isAuto,
  howTo,
  listOpen,
  listOpenAuto,
  myActive,
  listOpenBountiesBy,
  isPastDeadline,
  parseDetails,
  createQuest,
  createBounty,
  acceptProblem,
  accept,
  drop,
  claimProblem,
  openClaim,
  completeAuto,
  acceptedMembers,
  creditVoiceMinute,
  voiceMinutes,
  memberStatus,
  takerCount,
  canReview,
  reviewClaim,
  cancel,
  closeQuest,
  expireDue,
  pendingClaimCount,
  completerCount,
  enrollees
};
