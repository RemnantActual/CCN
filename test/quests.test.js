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

let n = 0;
const member = () => `member-${++n}`;
const asTier = (tier) => ({ roles: [config.roles[tier]] });
const give = (id, amounts) => tokens.grantMany(id, amounts, { reason: "test", actorId: null, ref: null });
const newQuest = (rank = "C", reward = { red: 2 }) =>
  quests.createQuest({ title: "Touch grass", description: "Go outside", rank, reward, posterId: "admin" });

test("parseDetails validates title, description and days", () => {
  assert.deepEqual(quests.parseDetails({ title: " T ", description: " D ", days: "" }), { title: "T", description: "D", days: 0 });
  assert.equal(quests.parseDetails({ title: "T", description: "D", days: "7" }).days, 7);
  assert.ok(quests.parseDetails({ title: "", description: "D" }).error);
  assert.ok(quests.parseDetails({ title: "T", description: "  " }).error);
  for (const days of ["0", "31", "1.5", "soon"]) assert.ok(quests.parseDetails({ title: "T", description: "D", days }).error, days);
});

test("several quests can be open at once and a deadline is stored", () => {
  const a = newQuest();
  const b = quests.createQuest({ title: "B", description: "B", rank: "S", reward: { blue: 1 }, days: 3, posterId: "admin" });
  const open = quests.listOpen().map((q) => q.id);
  assert.ok(open.includes(a.id) && open.includes(b.id));
  assert.equal(a.deadline_at, null);
  assert.ok(b.deadline_at);
});

test("rank gate blocks lower tiers, live", () => {
  const s = newQuest("S");
  const hunter = member();
  assert.match(quests.claimProblem(s, hunter, asTier("cognizants")), /Rank S/);
  assert.equal(quests.claimProblem(s, hunter, asTier("trustedFew")), null);
  assert.equal(quests.claimProblem(newQuest("D"), hunter, asTier("randoms")), null);
  assert.match(quests.claimProblem(newQuest("D"), hunter, { roles: [] }), /server members/);
});

test("a quest pays each member once, and only on approval", () => {
  const q = newQuest("C", { red: 2, cyan: 1 });
  const [a, b] = [member(), member()];
  for (const id of [a, b]) assert.deepEqual(quests.openClaim(q.id, id, "proof", asTier("randoms")), { ok: true });
  assert.ok(quests.openClaim(q.id, a, "again", asTier("randoms")).error, "pending blocks a second claim");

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

test("a bounty takes escrow, and an unaffordable one is rejected with nothing taken", () => {
  const poster = member();
  give(poster, { red: 3 });
  assert.match(quests.createBounty({ title: "T", description: "D", reward: { red: 5 }, posterId: poster }).error, /enough tokens/);
  assert.equal(tokens.getBalance(poster, "red"), 3);
  assert.equal(quests.listOpenBountiesBy(poster).length, 0, "no row left behind");

  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { red: 2 }, days: 7, posterId: poster });
  assert.equal(quest.kind, "bounty");
  assert.equal(tokens.getBalance(poster, "red"), 1);
});

test("a bounty pays the first approved hunter once and closes", () => {
  const poster = member();
  give(poster, { green: 4 });
  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { green: 4 }, posterId: poster });
  const [h1, h2] = [member(), member()];
  assert.match(quests.claimProblem(quest, poster, asTier("randoms")), /own bounty/);
  quests.openClaim(quest.id, h1, "p", asTier("randoms"));
  quests.openClaim(quest.id, h2, "p", asTier("randoms"));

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
  const { quest } = quests.createBounty({ title: "T", description: "D", reward: { yellow: 1 }, days: 1, posterId: poster });
  const q = quests.createQuest({ title: "Q", description: "D", rank: "D", reward: { red: 1 }, days: 1, posterId: "admin" });
  db.prepare("UPDATE quests SET deadline_at = datetime('now', '-1 minute') WHERE id IN (?, ?)").run(quest.id, q.id);

  assert.match(quests.claimProblem(quests.getQuest(q.id), member(), asTier("randoms")), /closed/, "past deadline blocks before the sweep");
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
