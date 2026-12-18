// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ActivityType } = require("discord.js");
const db = require("../src/db/db");
const tokens = require("../src/lib/tokens");
const orders = require("../src/lib/orders/orders");
const claims = require("../src/lib/orders/claims");
const referrals = require("../src/lib/referrals");
const { getType } = require("../src/lib/orders/types");
const config = require("../src/config");

let n = 0;
const member = () => `member-${++n}`;
const closeActive = () => db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run();
const total = (id) => Object.values(tokens.getBalances(id)).reduce((a, b) => a + b, 0);
const newOrder = (type, target, reward = { red: 1 }) => {
  closeActive();
  return orders.createOrder({ type, target, reward, createdBy: "admin" });
};

const dms = [];
const fakeClient = (extra = {}) => ({
  users: { fetch: async (id) => ({ username: id, send: async (text) => dms.push([id, text]) }) },
  channels: { fetch: async () => null },
  ...extra
});

// ---------- create-new poll / thread ----------

test("poll parseCreate accepts good input and rejects bad", () => {
  const poll = getType("poll");
  assert.deepEqual(poll.parseCreate({ question: " Best game? ", answers: "A\n\n B \nC", hours: "" }).spec, {
    question: "Best game?",
    answers: ["A", "B", "C"],
    hours: 24
  });
  assert.equal(poll.parseCreate({ question: "Q", answers: "A\nB", hours: "48" }).spec.hours, 48);
  assert.ok(poll.parseCreate({ question: "", answers: "A\nB" }).error);
  assert.ok(poll.parseCreate({ question: "Q", answers: "only one" }).error);
  assert.ok(poll.parseCreate({ question: "Q", answers: Array.from({ length: 11 }, (_, i) => `a${i}`).join("\n") }).error);
  assert.ok(poll.parseCreate({ question: "Q", answers: `A\n${"x".repeat(56)}` }).error);
  for (const hours of ["0", "769", "1.5", "soon"]) assert.ok(poll.parseCreate({ question: "Q", answers: "A\nB", hours }).error, hours);
});

test("thread parseCreate needs a name, message optional", () => {
  const reply = getType("reply");
  assert.deepEqual(reply.parseCreate({ name: " Clips ", message: "" }).spec, { name: "Clips", message: null });
  assert.ok(reply.parseCreate({ name: "  ", message: "hi" }).error);
  assert.ok(reply.parseCreate({ name: "x".repeat(101) }).error);
});

test("a new poll is created after the order exists, and only votes on it pay", async () => {
  const spec = { question: "Q?", answers: ["A", "B"], hours: 24 };
  const order = newOrder("poll", { pending: true, channelId: "pc", create: spec }, { cyan: 1 });
  const early = member();
  // Before the poll exists nothing can match.
  await orders.handleEvent(fakeClient(), "pollVote", { poll: { messageId: undefined } }, early);
  assert.equal(total(early), 0);

  let sentPoll;
  const channel = {
    isTextBased: () => true,
    send: async (payload) => {
      sentPoll = payload.poll;
      return { id: "newpoll", guildId: "guild", channelId: "pc" };
    }
  };
  const client = fakeClient({ channels: { fetch: async () => channel } });
  const made = await orders.materializeTarget(client, order);
  assert.equal(made.error, undefined);
  assert.equal(sentPoll.duration, 24);
  assert.deepEqual(made.order.target, { guildId: "guild", channelId: "pc", messageId: "newpoll", question: "Q?" });

  const voter = member();
  await orders.handleEvent(client, "pollVote", { poll: { messageId: "newpoll" } }, voter);
  assert.equal(tokens.getBalance(voter, "cyan"), 1);
});

test("a new thread becomes the target; the parent channel doesn't count while pending", async () => {
  const order = newOrder("reply", { pending: true, channelId: "parent", create: { name: "T", message: "hello" } });
  const parentPoster = member();
  await orders.handleEvent(fakeClient(), "message", { channelId: "parent", author: { id: parentPoster } });
  assert.equal(total(parentPoster), 0);

  const opening = [];
  const parent = { threads: { create: async () => ({ id: "thr", send: async (m) => opening.push(m) }) } };
  const made = await orders.materializeTarget(fakeClient({ channels: { fetch: async () => parent } }), order);
  assert.deepEqual(made.order.target, { channelId: "thr", name: "T" });
  assert.deepEqual(opening, ["hello"]);

  const replier = member();
  await orders.handleEvent(fakeClient(), "message", { channelId: "thr", author: { id: replier } });
  assert.equal(total(replier), 1);
});

test("a failed creation cancels the order quietly and frees the slot", async () => {
  const order = newOrder("poll", { pending: true, channelId: "nope", create: { question: "Q", answers: ["A", "B"], hours: 1 } });
  const made = await orders.materializeTarget(fakeClient(), order);
  assert.ok(made.error);
  assert.equal(orders.getOrder(order.id).status, "cancelled");
  assert.equal(orders.getActiveOrder(), undefined);
});

// ---------- new types ----------

const attachments = (...types) => new Map(types.map((t, i) => [String(i), { contentType: t }]));

test("image orders pay only for an image in the target channel", async () => {
  newOrder("image", { channelId: "art" });
  const [a, b, c] = [member(), member(), member()];
  await orders.handleEvent(fakeClient(), "message", { channelId: "art", author: { id: a }, attachments: attachments("image/png") });
  await orders.handleEvent(fakeClient(), "message", { channelId: "art", author: { id: b }, attachments: attachments("video/mp4") });
  await orders.handleEvent(fakeClient(), "message", { channelId: "other", author: { id: c }, attachments: attachments("image/jpeg") });
  await orders.handleEvent(fakeClient(), "message", { channelId: "art", author: { id: c }, attachments: new Map() });
  assert.deepEqual([total(a), total(b), total(c)], [1, 0, 0]);
});

test("game orders pay on a matching Playing presence, and the sweep catches people already in-game", async () => {
  const game = config.gameTags[0];
  newOrder("game", { game });
  const [a, b] = [member(), member()];
  await orders.handleEvent(fakeClient(), "presence", a, [{ type: ActivityType.Playing, name: game }]);
  await orders.handleEvent(fakeClient(), "presence", b, [{ type: ActivityType.Playing, name: config.gameTags[1] }]);
  await orders.handleEvent(fakeClient(), "presence", b, [{ type: ActivityType.Listening, name: game }]);
  assert.deepEqual([total(a), total(b)], [1, 0]);

  const already = member();
  const m = (id, act) => [id, { id, user: { bot: false }, presence: { activities: act } }];
  const guild = {
    members: {
      cache: new Map([m(already, [{ type: ActivityType.Playing, name: game }]), m(member(), [{ type: ActivityType.Playing, name: "Something Else" }])])
    }
  };
  await orders.runOrderSweep(fakeClient({ guilds: { cache: new Map([["guild", guild]]) } }));
  assert.equal(total(already), 1);
});

test("check-in orders pay once", async () => {
  newOrder("checkin", {});
  const a = member();
  await orders.handleEvent(fakeClient(), "checkin", a);
  await orders.handleEvent(fakeClient(), "checkin", a);
  assert.equal(total(a), 1);
});

// processJoin needs a guild whose invite fetch shows the used invite.
async function joinVia(inviter, invitee, { ageMs = 30 * 86400e3 } = {}) {
  const code = `c-${invitee}`;
  referrals.snapshots.set("guild", new Map([[code, { uses: 0, maxUses: 0, inviterId: inviter }]]));
  const guild = { id: "guild", invites: { fetch: async () => new Map([[code, { code, uses: 1, inviterId: inviter }]]) } };
  await referrals.processJoin({
    id: invitee,
    user: { bot: false, tag: invitee, createdTimestamp: Date.now() - ageMs },
    guild,
    client: fakeClient()
  });
}

test("a recruit order pays on top of the normal referral tokens", async () => {
  newOrder("recruit", {}, { spectrum: 1 });
  const inviter = member();
  await joinVia(inviter, member());
  const b = tokens.getBalances(inviter);
  assert.equal(b.red + b.green + b.blue, 2, "referral join reward");
  assert.equal(b.spectrum, 1, "order reward");
});

test("a recruit order doesn't pay for young accounts, unknown inviters or rejoins", async () => {
  newOrder("recruit", {}, { spectrum: 1 });
  const inviter = member();
  await joinVia(inviter, member(), { ageMs: 3600e3 });
  assert.equal(total(inviter), 0);

  const rejoiner = member();
  referrals.recordJoin(rejoiner, "someone-else", "old");
  await joinVia(inviter, rejoiner);
  assert.equal(total(inviter), 0);
});

// ---------- manual orders ----------

test("manual parseTask", () => {
  const manual = getType("manual");
  assert.deepEqual(manual.parseTask("  Go for a run "), { target: { task: "Go for a run" } });
  assert.ok(manual.parseTask(" ").error);
});

test("a manual claim pays once on approval", () => {
  const order = newOrder("manual", { task: "Run" }, { blue: 2 });
  const a = member();
  assert.deepEqual(claims.openClaim(order.id, a, "pic link"), { ok: true });
  assert.ok(claims.openClaim(order.id, a, "again").error, "no double claim while pending");
  const first = claims.reviewClaim(order.id, a, true, "admin");
  assert.equal(first.paid, true);
  assert.equal(claims.reviewClaim(order.id, a, true, "admin"), null);
  assert.equal(tokens.getBalance(a, "blue"), 2);
  assert.ok(claims.openClaim(order.id, a, "").error, "already paid");
});

test("a denied claim pays nothing and can be claimed again", () => {
  const order = newOrder("manual", { task: "Cook" });
  const a = member();
  claims.openClaim(order.id, a, null);
  assert.equal(claims.reviewClaim(order.id, a, false, "admin").status, "denied");
  assert.equal(total(a), 0);
  assert.deepEqual(claims.openClaim(order.id, a, "better proof"), { ok: true });
  assert.equal(claims.reviewClaim(order.id, a, true, "admin").paid, true);
  assert.equal(total(a), 1);
});

test("claims on a closed order are refused, but a pending one can still be approved after it closes", async () => {
  const order = newOrder("manual", { task: "Read" });
  const a = member();
  claims.openClaim(order.id, a, null);
  await orders.endOrder(fakeClient(), order.id, "ended", "admin");
  assert.ok(claims.openClaim(order.id, member(), null).error);
  assert.equal(claims.reviewClaim(order.id, a, true, "admin").paid, true);
  assert.equal(total(a), 1);
});

test("only manual orders can be claimed", () => {
  const order = newOrder("checkin", {});
  assert.ok(claims.openClaim(order.id, member(), null).error);
});

// ---------- board colours ----------

test("an order keeps the front it was made with, and its website content carries it", () => {
  const siteOrder = require("../src/lib/orders/siteOrder");
  const client = { channels: { cache: new Map() } };
  const order = (closeActive(), orders.createOrder({ type: "checkin", target: {}, reward: { red: 1 }, createdBy: "admin", front: "automatons" }));
  assert.equal(order.front, "automatons");
  assert.equal(orders.getActiveOrder().front, "automatons");
  assert.equal(siteOrder.contentFor(client, order).front, "automatons");
  const plain = newOrder("checkin", {});
  assert.equal(plain.front, null);
  assert.equal(siteOrder.contentFor(client, plain).front, null);
});
