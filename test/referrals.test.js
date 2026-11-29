// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";

const test = require("node:test");
const assert = require("node:assert/strict");
const tokens = require("../src/lib/tokens");
const referrals = require("../src/lib/referrals");
const config = require("../src/config");

let n = 0;
const id = () => `user-${++n}`;
const tierTotal = (who, tier) =>
  tokens.TOKENS.filter((t) => t.tier === tier).reduce((sum, t) => sum + tokens.getBalance(who, t.key), 0);
const total = (who) => [1, 2, 3].reduce((s, t) => s + tierTotal(who, t), 0);

const sent = [];
const fakeClient = {
  users: { fetch: async (uid) => ({ username: uid, send: async (text) => sent.push([uid, text]) }) },
  channels: { fetch: async () => ({ send: async (msg) => sent.push(["log", msg.content]) }) }
};
const fakeMember = (memberId, roleIds = [], extra = {}) => ({
  id: memberId,
  user: { bot: false, tag: memberId, createdTimestamp: Date.now() - 30 * 24 * 3600e3, ...extra.user },
  roles: { cache: new Set(roleIds), add: async (ids) => ids.forEach((r) => roleIds.push(r)) },
  client: fakeClient,
  guild: extra.guild
});

test("each milestone pays the right tier and count to the inviter", () => {
  const inviter = id();
  const invitee = id();
  referrals.recordJoin(invitee, inviter, "abc");
  assert.ok(tokens.rewardReferral(invitee, "join"));
  assert.equal(tierTotal(inviter, 1), 2);
  assert.ok(tokens.rewardReferral(invitee, "cognizant"));
  assert.equal(tierTotal(inviter, 2), 2);
  assert.ok(tokens.rewardReferral(invitee, "trusted"));
  assert.equal(tierTotal(inviter, 3), 1);
  assert.equal(total(invitee), 0);
});

test("a milestone pays once", () => {
  const inviter = id();
  const invitee = id();
  referrals.recordJoin(invitee, inviter, "abc");
  assert.ok(tokens.rewardReferral(invitee, "cognizant"));
  assert.equal(tokens.rewardReferral(invitee, "cognizant"), null);
  assert.equal(total(inviter), 2);
});

test("an unknown inviter never pays", () => {
  const invitee = id();
  referrals.recordJoin(invitee, null, null);
  for (const m of ["join", "cognizant", "trusted"]) assert.equal(tokens.rewardReferral(invitee, m), null);
});

test("a rejoin keeps the original inviter", () => {
  const first = id();
  const second = id();
  const invitee = id();
  assert.equal(referrals.recordJoin(invitee, first, "a"), true);
  assert.equal(referrals.recordJoin(invitee, second, "b"), false);
  tokens.rewardReferral(invitee, "trusted");
  assert.equal(tierTotal(first, 3), 1);
  assert.equal(total(second), 0);
});

test("milestones for each rank include the skipped ones", () => {
  assert.deepEqual(referrals.milestonesFor(null), []);
  assert.deepEqual(referrals.milestonesFor("randoms"), []);
  assert.deepEqual(referrals.milestonesFor("cognizants"), ["cognizant"]);
  assert.deepEqual(referrals.milestonesFor("trustedFew"), ["cognizant", "trusted"]);
  assert.deepEqual(referrals.milestonesFor("council"), ["cognizant", "trusted"]);
});

test("promotion straight to Trusted Few pays both and notifies", async () => {
  const inviter = id();
  const invitee = id();
  referrals.recordJoin(invitee, inviter, "abc");
  sent.length = 0;
  await referrals.checkPromotion(fakeClient, fakeMember(invitee, [config.roles.trustedFew]));
  assert.equal(tierTotal(inviter, 2), 2);
  assert.equal(tierTotal(inviter, 3), 1);
  assert.equal(sent.filter(([to]) => to === inviter).length, 2);
  assert.equal(sent.filter(([to]) => to === "log").length, 2);
  await referrals.checkPromotion(fakeClient, fakeMember(invitee, [config.roles.trustedFew]));
  assert.equal(total(inviter), 3);
});

const snap = (entries) => new Map(entries.map(([code, uses, maxUses = 0]) => [code, { uses, maxUses, inviterId: `owner-${code}` }]));

test("findUsedInvite picks the invite whose count went up", () => {
  assert.equal(referrals.findUsedInvite(snap([["a", 1], ["b", 4]]), snap([["a", 1], ["b", 5]])), "b");
  assert.equal(referrals.findUsedInvite(snap([["a", 1]]), snap([["a", 1], ["new", 1]])), "new");
});

test("findUsedInvite catches a used-up single-use invite", () => {
  assert.equal(referrals.findUsedInvite(snap([["a", 1], ["once", 0, 1]]), snap([["a", 1]])), "once");
});

test("findUsedInvite gives up when it can't tell", () => {
  assert.equal(referrals.findUsedInvite(snap([["a", 1], ["b", 1]]), snap([["a", 2], ["b", 2]])), null);
  assert.equal(referrals.findUsedInvite(snap([["a", 1]]), snap([["a", 1]])), null);
  assert.equal(referrals.findUsedInvite(snap([["x", 0, 1], ["y", 0, 1]]), snap([])), null);
});

function fakeGuild(beforeInvites, afterInvites) {
  const toColl = (list) => new Map(list.map((i) => [i.code, i]));
  let calls = 0;
  return { id: "guild", invites: { fetch: async () => toColl(calls++ === 0 ? beforeInvites : afterInvites) } };
}

test("a join through an invite pays the inviter and adds dividers", async () => {
  const inviter = id();
  const invitee = id();
  const guild = fakeGuild([{ code: "j1", uses: 0, inviterId: inviter }], [{ code: "j1", uses: 1, inviterId: inviter }]);
  referrals.snapshots.set("guild", new Map([["j1", { uses: 0, maxUses: 0, inviterId: inviter }]]));
  guild.invites.fetch(); // consume "before"
  const roles = [];
  await referrals.onMemberAdd(fakeMember(invitee, roles, { guild }));
  assert.equal(tierTotal(inviter, 1), 2);
  assert.deepEqual(new Set(roles), new Set(Object.values(config.dividerRoles)));
});

test("a young account gets no join reward but still pays on promotion", async () => {
  const inviter = id();
  const invitee = id();
  const guild = fakeGuild([], [{ code: "y1", uses: 1, inviterId: inviter }]);
  referrals.snapshots.set("guild", new Map([["y1", { uses: 0, maxUses: 0, inviterId: inviter }]]));
  guild.invites.fetch();
  await referrals.onMemberAdd(fakeMember(invitee, [], { guild, user: { createdTimestamp: Date.now() - 3600e3 } }));
  assert.equal(total(inviter), 0);
  await referrals.checkPromotion(fakeClient, fakeMember(invitee, [config.roles.cognizants]));
  assert.equal(tierTotal(inviter, 2), 2);
});

test("inviting yourself pays nothing", async () => {
  const self = id();
  const guild = fakeGuild([], [{ code: "s1", uses: 1, inviterId: self }]);
  referrals.snapshots.set("guild", new Map([["s1", { uses: 0, maxUses: 0, inviterId: self }]]));
  guild.invites.fetch();
  await referrals.onMemberAdd(fakeMember(self, [], { guild }));
  await referrals.checkPromotion(fakeClient, fakeMember(self, [config.roles.trustedFew]));
  assert.equal(total(self), 0);
});

test("referral stats count joins and paid milestones only", () => {
  const inviter = id();
  assert.match(referrals.formatReferralStats(referrals.referralStats(inviter)), /none yet/);
  const [a, b, c] = [id(), id(), id()];
  for (const x of [a, b, c]) referrals.recordJoin(x, inviter, "st");
  tokens.rewardReferral(a, "cognizant");
  tokens.rewardReferral(b, "cognizant");
  tokens.rewardReferral(b, "trusted");
  assert.deepEqual(referrals.referralStats(inviter), { joined: 3, cognizant: 2, trusted: 1 });
  assert.match(referrals.formatReferralStats(referrals.referralStats(inviter)), /3 joined · 2 made Cognizants · 1 made Trusted Few/);
});
