// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";

const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../src/db/db");
const tokens = require("../src/lib/tokens");
const orders = require("../src/lib/orders/orders");

let n = 0;
const member = () => `member-${++n}`;
const meta = { reason: "admin_grant", actorId: "admin" };
const dms = [];
const fakeClient = (channelMembers = []) => ({
  users: { fetch: async (id) => ({ send: async (text) => dms.push([id, text]) }) },
  channels: {
    fetch: async () => null,
    cache: { get: () => ({ members: new Map(channelMembers.map((id) => [id, { id, user: { bot: false } }])) }) }
  }
});
const closeActive = () => db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run();

test("each fusion recipe spends its inputs and makes one output", () => {
  for (const recipe of tokens.RECIPES) {
    const id = member();
    for (const [t, amt] of Object.entries(recipe.inputs)) tokens.grant(id, t, amt, meta);
    assert.equal(tokens.fuse(id, recipe.key), true, recipe.key);
    const b = tokens.getBalances(id);
    for (const t of Object.keys(recipe.inputs)) assert.equal(b[t], 0, `${recipe.key} spent ${t}`);
    assert.equal(b[recipe.output], 1, `${recipe.key} made ${recipe.output}`);
  }
});

test("every Full Spectrum route costs exactly one of each primary", () => {
  const primaryCost = (recipe) => {
    const cost = { red: 0, green: 0, blue: 0 };
    for (const [t, amt] of Object.entries(recipe.inputs)) {
      const made = tokens.RECIPES.find((r) => r.output === t && r.key === t);
      for (const [p, k] of Object.entries(made ? made.inputs : { [t]: 1 })) cost[p] += k * amt;
    }
    return cost;
  };
  for (const r of tokens.RECIPES.filter((r) => r.output === "spectrum")) assert.deepEqual(primaryCost(r), { red: 1, green: 1, blue: 1 }, r.key);
});

test("a fusion you can't afford changes nothing", () => {
  const id = member();
  tokens.grant(id, "red", 1, meta);
  assert.equal(tokens.fuse(id, "rgb"), false);
  assert.deepEqual(tokens.getBalances(id), { ...Object.fromEntries(tokens.TOKEN_KEYS.map((k) => [k, 0])), red: 1 });
});

test("remove is capped at the balance and never goes negative", () => {
  const id = member();
  tokens.grant(id, "blue", 3, meta);
  assert.deepEqual(tokens.remove(id, "blue", 5, { reason: "admin_remove" }), { removed: 3, capped: true, balance: 0 });
  assert.deepEqual(tokens.remove(id, "blue", 1, { reason: "admin_remove" }), { removed: 0, capped: true, balance: 0 });
});

test("spend is all-or-nothing", () => {
  const id = member();
  tokens.grant(id, "red", 2, meta);
  assert.equal(tokens.spend(id, { red: 1, green: 1 }, { reason: "redeem" }), false);
  assert.equal(tokens.getBalance(id, "red"), 2);
  assert.equal(tokens.spend(id, { red: 2 }, { reason: "redeem" }), true);
  assert.equal(tokens.getBalance(id, "red"), 0);
});

test("every change is in the ledger with the balance after it", () => {
  const id = member();
  tokens.grant(id, "red", 2, meta);
  tokens.grant(id, "green", 1, meta);
  tokens.fuse(id, "yellow");
  const rows = db.prepare("SELECT token, delta, balance_after, reason FROM token_ledger WHERE discord_id = ? ORDER BY id").all(id);
  assert.deepEqual(rows.map((r) => [r.token, r.delta, r.balance_after, r.reason]), [
    ["red", 2, 2, "admin_grant"],
    ["green", 1, 1, "admin_grant"],
    ["red", -1, 1, "fusion"],
    ["green", -1, 0, "fusion"],
    ["yellow", 1, 1, "fusion"]
  ]);
});

test("only one order can be active", () => {
  closeActive();
  const a = orders.createOrder({ type: "reply", target: { channelId: "c" }, reward: { red: 1 }, createdBy: "admin" });
  assert.ok(a);
  assert.equal(orders.createOrder({ type: "reply", target: { channelId: "c" }, reward: { red: 1 }, createdBy: "admin" }), null);
  closeActive();
});

test("a member is paid once per order, and gets a DM", async () => {
  closeActive();
  const order = orders.createOrder({ type: "reply", target: { channelId: "chan" }, reward: { red: 2, blue: 1 }, createdBy: "admin" });
  const id = member();
  const client = fakeClient();
  const msg = { channelId: "chan", author: { id } };
  await orders.handleEvent(client, "message", msg);
  await orders.handleEvent(client, "message", msg);
  await orders.handleEvent(client, "message", { channelId: "other", author: { id: member() } });
  assert.equal(tokens.getBalance(id, "red"), 2);
  assert.equal(tokens.getBalance(id, "blue"), 1);
  assert.deepEqual(orders.getCompleters(order.id), [id]);
  assert.equal(dms.filter(([who]) => who === id).length, 1);
  closeActive();
});

test("react and poll types match only their target message", async () => {
  closeActive();
  orders.createOrder({ type: "react", target: { guildId: "guild", channelId: "c", messageId: "m1" }, reward: { green: 1 }, createdBy: "admin" });
  const a = member(), b = member();
  await orders.handleEvent(fakeClient(), "reaction", { message: { id: "m1" } }, { id: a });
  await orders.handleEvent(fakeClient(), "reaction", { message: { id: "m2" } }, { id: b });
  assert.equal(tokens.getBalance(a, "green"), 1);
  assert.equal(tokens.getBalance(b, "green"), 0);
  closeActive();

  orders.createOrder({ type: "poll", target: { guildId: "guild", channelId: "c", messageId: "p1" }, reward: { cyan: 1 }, createdBy: "admin" });
  await orders.handleEvent(fakeClient(), "pollVote", { poll: { messageId: "p1" } }, a);
  await orders.handleEvent(fakeClient(), "pollVote", { poll: { messageId: "p2" } }, b);
  assert.equal(tokens.getBalance(a, "cyan"), 1);
  assert.equal(tokens.getBalance(b, "cyan"), 0);
  closeActive();
});

test("voice orders pay once the minutes add up", async () => {
  closeActive();
  orders.createOrder({ type: "voice", target: { channelId: "vc", minutes: 2 }, reward: { magenta: 1 }, createdBy: "admin" });
  const id = member();
  const client = fakeClient([id]);
  await orders.runOrderSweep(client);
  assert.equal(tokens.getBalance(id, "magenta"), 0);
  await orders.runOrderSweep(client);
  await orders.runOrderSweep(client);
  assert.equal(tokens.getBalance(id, "magenta"), 1);
  closeActive();
});

test("an overdue order expires and stops paying", async () => {
  closeActive();
  const order = orders.createOrder({ type: "reply", target: { channelId: "late" }, reward: { red: 1 }, createdBy: "admin" });
  db.prepare("UPDATE orders SET deadline_at = datetime('now', '-1 minute') WHERE id = ?").run(order.id);
  const id = member();
  await orders.handleEvent(fakeClient(), "message", { channelId: "late", author: { id } });
  assert.equal(tokens.getBalance(id, "red"), 0);
  await orders.runOrderSweep(fakeClient());
  assert.equal(orders.getOrder(order.id).status, "expired");
  assert.equal(orders.getActiveOrder(), undefined);
  assert.equal(await orders.endOrder(fakeClient(), order.id, "ended", "admin"), false);
});

test("a check-in pays one random primary, once per check-in window", () => {
  const id = member();
  const first = tokens.rewardCheckin(id);
  assert.ok(["red", "green", "blue"].includes(first.token));
  assert.equal(Object.values(tokens.getBalances(id)).reduce((a, b) => a + b, 0), 1);

  const second = tokens.rewardCheckin(id);
  assert.equal(second.token, null);
  assert.ok(second.nextAt > Date.now() + 23 * 3600e3);

  db.prepare("UPDATE token_ledger SET created_at = datetime('now', '-25 hours') WHERE discord_id = ? AND reason = 'checkin_reward'").run(id);
  assert.ok(tokens.rewardCheckin(id).token);
});

test("a 0-hour check-in interval still only pays once an hour", () => {
  const id = member();
  db.prepare("INSERT INTO users (discord_id, checkin_interval_hours) VALUES (?, 0)").run(id);
  assert.ok(tokens.rewardCheckin(id).token);
  assert.equal(tokens.rewardCheckin(id).token, null);
});
