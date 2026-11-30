// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";

const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../src/db/db");
const config = require("../src/config");
const tokens = require("../src/lib/tokens");
const quests = require("../src/lib/quests/quests");
const board = require("../src/lib/quests/board");
const auto = require("../src/lib/quests/auto");
const { deadlineMs, deadlineAt } = require("../src/lib/deadlines");

let n = 0;
const member = () => `member-${++n}`;
const asTier = (tier) => ({ roles: [config.roles[tier]] });
const give = (id, amounts) => tokens.grantMany(id, amounts, { reason: "test", actorId: null, ref: null });
const newQuest = (rank = "C", reward = { red: 2 }, type = "manual", target = {}) =>
  quests.createQuest({ title: "Touch grass", description: "Go outside", rank, reward, posterId: "admin", type, target });
// Accept, then submit proof.
const takeAndClaim = (questId, id, tier = "randoms") => {
  assert.deepEqual(quests.accept(questId, id, asTier(tier)), { ok: true });
  return quests.openClaim(questId, id, "proof", asTier(tier));
};
const fakeClient = () => ({ users: { fetch: async () => ({ send: async () => {} }) }, channels: { fetch: async () => null, cache: new Map() } });

test("parseDetails validates title and description", () => {
  assert.deepEqual(quests.parseDetails({ title: " T ", description: " D " }), { title: "T", description: "D" });
  assert.ok(quests.parseDetails({ title: "", description: "D" }).error);
  assert.ok(quests.parseDetails({ title: "T", description: "  " }).error);
});

test("several quests can be open at once and a deadline is stored", () => {
  const a = newQuest();
  const b = quests.createQuest({ title: "B", description: "B", rank: "S", reward: { blue: 1 }, deadlineMs: deadlineMs("3d"), posterId: "admin" });
  const open = quests.listOpen().map((q) => q.id);
  assert.ok(open.includes(a.id) && open.includes(b.id));
  assert.equal(a.deadline_at, null);
  assert.ok(b.deadline_at);
});

test("rank gate blocks lower tiers, live", () => {
  const s = newQuest("S");
  const hunter = member();
  assert.match(quests.acceptProblem(s, hunter, asTier("cognizants")), /Rank S/);
  assert.ok(quests.accept(s.id, hunter, asTier("cognizants")).error);
  assert.equal(quests.acceptProblem(s, hunter, asTier("trustedFew")), null);
  assert.equal(quests.acceptProblem(newQuest("D"), hunter, asTier("randoms")), null);
  assert.match(quests.acceptProblem(newQuest("D"), hunter, { roles: [] }), /server members/);
});

test("a quest pays each member once, and only on approval", () => {
  const q = newQuest("C", { red: 2, cyan: 1 });
  const [a, b] = [member(), member()];
  assert.match(quests.openClaim(q.id, a, "proof", asTier("randoms")).error, /Accept it first/);
  for (const id of [a, b]) assert.deepEqual(takeAndClaim(q.id, id), { ok: true });
  assert.ok(quests.openClaim(q.id, a, "again", asTier("randoms")).error, "pending blocks a second claim");
  assert.ok(quests.accept(q.id, a, asTier("randoms")).error, "can't re-accept while pending");

  assert.equal(quests.reviewClaim(q.id, a, true, "admin").paid, true);
  assert.equal(quests.reviewClaim(q.id, a, true, "admin").error, "Already reviewed.");
  assert.equal(tokens.getBalance(a, "red"), 2);
  assert.equal(tokens.getBalance(a, "cyan"), 1);
  assert.match(quests.claimProblem(q, a, asTier("randoms")), /already completed/);

  assert.equal(quests.reviewClaim(q.id, b, false, "admin").status, "denied");
  assert.equal(tokens.getBalance(b, "red"), 0);
  assert.deepEqual(quests.openClaim(q.id, b, "better proof", asTier("randoms")), { ok: true }, "denied can re-claim");
  assert.equal(quests.completerCount(q.id), 1);
});

test("enrollees lists everyone who accepted, with their claim status", () => {
  const q = newQuest();
  const [a, b, c] = [member(), member(), member()];
  assert.deepEqual(quests.enrollees(q.id), []);
  quests.accept(q.id, a, asTier("randoms"));
  takeAndClaim(q.id, b);
  takeAndClaim(q.id, c);
  quests.reviewClaim(q.id, c, true, "admin");
  const byId = Object.fromEntries(quests.enrollees(q.id).map((r) => [r.discord_id, r.status]));
  assert.deepEqual(byId, { [a]: "accepted", [b]: "pending", [c]: "approved" });
  quests.cancel(q.id, "admin"); // keep later board tests under the 25-option select cap
});

test("a bounty takes escrow, and an unaffordable one is rejected with nothing taken", () => {
  const poster = member();
  give(poster, { red: 3 });
  assert.match(quests.createBounty({ title: "T", description: "D", reward: { red: 5 }, posterId: poster }).error, /enough tokens/);
  assert.equal(tokens.getBalance(poster, "red"), 3);
  assert.equal(quests.listOpenBountiesBy(poster).length, 0, "no row left behind");

  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { red: 2 }, deadlineMs: deadlineMs("7d"), posterId: poster });
  assert.equal(quest.kind, "bounty");
  assert.equal(tokens.getBalance(poster, "red"), 1);
});

test("a bounty pays the first approved hunter once and closes", () => {
  const poster = member();
  give(poster, { green: 4 });
  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { green: 4 }, posterId: poster });
  const [h1, h2] = [member(), member()];
  assert.match(quests.acceptProblem(quest, poster, asTier("randoms")), /own bounty/);
  takeAndClaim(quest.id, h1);
  takeAndClaim(quest.id, h2);

  assert.equal(quests.canReview(quest, poster, null), true, "poster can review from a DM");
  assert.equal(quests.canReview(quest, h1, asTier("trustedFew")), false);
  assert.equal(quests.canReview(quest, h1, asTier("council")), true);

  assert.equal(quests.reviewClaim(quest.id, h1, true, poster).paid, true);
  assert.equal(tokens.getBalance(h1, "green"), 4);
  assert.equal(quests.getQuest(quest.id).status, "closed");
  assert.equal(quests.getQuest(quest.id).winner_id, h1);

  assert.match(quests.reviewClaim(quest.id, h2, true, poster).error, /already closed/);
  assert.equal(tokens.getBalance(h2, "green"), 0);
  assert.equal(quests.cancel(quest.id, poster), null, "can't cancel (and refund) after paying");
  assert.equal(tokens.getBalance(poster, "green"), 0);
});

test("cancel refunds a bounty exactly once", () => {
  const poster = member();
  give(poster, { blue: 2 });
  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { blue: 2 }, posterId: poster });
  assert.ok(quests.cancel(quest.id, poster));
  assert.equal(quests.cancel(quest.id, poster), null);
  assert.equal(tokens.getBalance(poster, "blue"), 2);
});

test("expiry closes past-deadline quests and refunds bounties once", () => {
  const poster = member();
  give(poster, { yellow: 1 });
  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { yellow: 1 }, deadlineMs: deadlineMs("1h"), posterId: poster });
  const q = quests.createQuest({ title: "Q", description: "D", rank: "D", reward: { red: 1 }, deadlineMs: deadlineMs("1h"), posterId: "admin" });
  db.prepare("UPDATE quests SET deadline_at = datetime('now', '-1 minute') WHERE id IN (?, ?)").run(quest.id, q.id);

  assert.match(quests.acceptProblem(quests.getQuest(q.id), member(), asTier("randoms")), /closed/, "past deadline blocks before the sweep");
  const expired = quests.expireDue().map((x) => x.id);
  assert.ok(expired.includes(quest.id) && expired.includes(q.id));
  assert.deepEqual(quests.expireDue(), []);
  assert.equal(tokens.getBalance(poster, "yellow"), 1);
});

test("open-bounty cap per member", () => {
  const poster = member();
  give(poster, { red: 10 });
  for (let i = 0; i < quests.maxOpenBounties(); i++) assert.ok(quests.createBounty({ title: `T${i}`, description: "D", reward: { red: 1 }, posterId: poster }).quest);
  assert.match(quests.createBounty({ title: "one more", description: "D", reward: { red: 1 }, posterId: poster }).error, /open bounties/);
  assert.equal(tokens.getBalance(poster, "red"), 10 - quests.maxOpenBounties());
});

test("board payload renders within Discord limits", () => {
  for (let i = 0; i < 30; i++) newQuest(quests.RANKS[i % 5]);
  const payload = board.boardPayload();
  assert.equal(payload.embeds.length, 2);
  for (const e of payload.embeds) assert.ok(e.data.description.length <= 4096);
  const select = payload.components[0].toJSON().components[0];
  assert.ok(select.options.length <= 25);
  for (const o of select.options) assert.ok(o.label.length <= 100);
});

test("drop gives a quest back before proof, not after", () => {
  const q = newQuest();
  const a = member();
  quests.accept(q.id, a, asTier("randoms"));
  assert.equal(quests.drop(q.id, a), true);
  assert.equal(quests.memberStatus(q.id, a), null);
  takeAndClaim(q.id, a);
  assert.equal(quests.drop(q.id, a), false, "pending proof can't be dropped");
});

test("auto quests pay accepted members once, and ignore everyone else", async () => {
  const q = newQuest("D", { magenta: 1 }, "checkin");
  assert.equal(quests.isAuto(q), true);
  const [taker, bystander] = [member(), member()];
  quests.accept(q.id, taker, asTier("randoms"));
  assert.match(quests.claimProblem(q, taker, asTier("randoms")), /automatically/, "no proof for auto quests");

  await auto.handleQuestEvent(fakeClient(), "checkin", bystander);
  await auto.handleQuestEvent(fakeClient(), "checkin", taker);
  await auto.handleQuestEvent(fakeClient(), "checkin", taker);
  assert.equal(tokens.getBalance(taker, "magenta"), 1);
  assert.equal(tokens.getBalance(bystander, "magenta"), 0);
  assert.equal(quests.memberStatus(q.id, taker), "approved");
  assert.equal(quests.completerCount(q.id), 1);
});

test("an auto quest stops paying once closed", async () => {
  const q = newQuest("D", { red: 1 }, "checkin");
  const a = member();
  quests.accept(q.id, a, asTier("randoms"));
  quests.cancel(q.id, "admin");
  await auto.handleQuestEvent(fakeClient(), "checkin", a);
  assert.equal(tokens.getBalance(a, "red"), 0);
});

test("voice quests count minutes only for accepted members", async () => {
  const q = newQuest("D", { blue: 1 }, "voice", { channelId: "vc", minutes: 2 });
  const [a, other] = [member(), member()];
  quests.accept(q.id, a, asTier("randoms"));
  const inVoice = (ids) => ({ size: ids.length, values: () => ids.map((id) => ({ id, user: { bot: false } })) });
  const client = { ...fakeClient(), channels: { fetch: async () => null, cache: new Map([["vc", { members: inVoice([a, other]) }]]) } };
  await auto.runAutoSweep(client);
  assert.equal(quests.voiceMinutes(q.id, a), 1);
  assert.equal(quests.voiceMinutes(q.id, other), 0);
  await auto.runAutoSweep(client);
  assert.equal(tokens.getBalance(a, "blue"), 1);
  await auto.runAutoSweep(client);
  assert.equal(tokens.getBalance(a, "blue"), 1, "paid once");
});

test("detail screen shows the right buttons for each stage", () => {
  const q = newQuest();
  const a = member();
  const ids = () => board.detailPayload(quests.getQuest(q.id), a, asTier("randoms")).components.flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  assert.deepEqual(ids(), [board.ACCEPT_PREFIX + q.id]);
  quests.accept(q.id, a, asTier("randoms"));
  assert.deepEqual(ids(), [board.CLAIM_PREFIX + q.id, board.DROP_PREFIX + q.id]);
  quests.openClaim(q.id, a, "p", asTier("randoms"));
  assert.deepEqual(ids(), []);
  quests.reviewClaim(q.id, a, true, "admin");
  assert.deepEqual(ids(), []);

  const auto1 = newQuest("D", { red: 1 }, "checkin");
  quests.accept(auto1.id, a, asTier("randoms"));
  const autoIds = board.detailPayload(quests.getQuest(auto1.id), a, asTier("randoms")).components.flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  assert.deepEqual(autoIds, [board.DROP_PREFIX + auto1.id]);
});

test("quest deadlines use the orders' deadline choices", () => {
  const before = Date.now();
  const q = quests.createQuest({ title: "D", description: "D", rank: "D", reward: { red: 1 }, deadlineMs: deadlineMs("6h"), posterId: "admin" });
  const at = new Date(q.deadline_at + "Z").getTime();
  assert.ok(Math.abs(at - (before + 6 * 3600e3)) < 5000);
  assert.equal(newQuest().deadline_at, null, "no deadline by default");
  assert.equal(deadlineAt(0), null);
  const { deadlineSelectRow } = require("../src/lib/deadlines");
  const values = (opts) => deadlineSelectRow("x", opts).toJSON().components[0].options.map((o) => o.value);
  assert.deepEqual(values(), ["none", "1h", "6h", "24h", "3d", "7d"]);
  assert.ok(!values({ allowNone: false }).includes("none"), "bounties always end");
});

test("Add to quest list offers only what you can take, and adds several at once", async () => {
  const a = member();
  const [q1, q2] = [newQuest("D"), newQuest("D", { red: 1 }, "checkin")];
  const high = newQuest("S");
  const offered = () => board.addListPayload(a, asTier("randoms")).components[0]?.toJSON().components[0].options.map((o) => Number(o.value)) ?? [];
  assert.ok(offered().includes(q1.id) && offered().includes(q2.id));
  assert.ok(!offered().includes(high.id), "rank-locked quests aren't offered");

  const shown = [];
  const interaction = {
    values: [String(q1.id), String(q2.id), String(high.id)],
    user: { id: a },
    member: asTier("randoms"),
    message: { flags: { has: () => true } },
    client: fakeClient(),
    update: async (p) => shown.push(p)
  };
  await board.handleAddPick(interaction);
  assert.equal(quests.memberStatus(q1.id, a), "accepted");
  assert.equal(quests.memberStatus(q2.id, a), "accepted");
  assert.equal(quests.memberStatus(high.id, a), null);
  assert.match(shown[0].content, /Added/);
  assert.match(shown[0].content, /Couldn't add/);
  assert.ok(!offered().includes(q1.id), "already on the list");
});

test("board counts move from 'on it' to 'done' when someone completes", async () => {
  const q = newQuest("D", { red: 1 }, "checkin");
  const a = member();
  quests.accept(q.id, a, asTier("randoms"));
  const line = () => board.boardPayload().embeds[0].data.description.split("\n\n").find((l) => l.includes(`#${q.id} ·`)) ?? board.boardPayload().embeds[0].data.description;
  assert.match(line(), /1 on it · 0 done/);
  await auto.handleQuestEvent(fakeClient(), "checkin", a);
  assert.match(line(), /0 on it · 1 done/);
});
