process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";
process.env.SITE_GITHUB_TOKEN = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config");
const site = require("../src/lib/site");
const { clearState } = require("../src/lib/hubs/pendingState");
const router = require("../src/events/interactionCreate");

// In-memory stand-in for GitHub's issues API; nothing here touches the network.
let issues, login, failWith, stale, sent, sendFails;
global.fetch = async (url, { method, body } = {}) => {
  if (url.startsWith("https://www.youtube.com/oembed")) {
    const video = decodeURIComponent(url).slice(-11);
    if (video.startsWith("gone")) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => ({ title: `Title ${video}`, author_name: "Band - Topic" }) };
  }
  if (failWith) return { ok: false, status: failWith };
  const data = body && JSON.parse(body);
  const id = Number(url.match(/issues\/(\d+)/)?.[1]);
  let out;
  if (method === "GET") out = stale ?? issues.filter((i) => i.state === "open");
  else if (method === "POST") issues.unshift((out = { number: issues.length + 1, state: "open", user: { login }, ...data }));
  else out = Object.assign(issues.find((i) => i.number === id), data);
  return { ok: true, json: async () => out };
};
test.beforeEach(() => { issues = []; login = "RemnantActual"; failWith = null; stale = null; sent = []; sendFails = false; site.forget(); clearState("m"); });

const COUNCIL = [config.roles.council], TRUSTED = [config.roles.trustedFew];
// Runs one step through the real router and returns the last thing the user sees.
let nextId = 0;
async function step(kind, customId, props = {}, roles = COUNCIL) {
  const seen = [];
  const is = (k) => () => kind === k;
  const see = async (r) => seen.push(r.toJSON ? r.toJSON() : r);
  await router.execute({
    id: String(++nextId), customId, guildId: "guild", channelId: "c", message: { id: "m" },
    member: { roles, user: { id: "0" } }, user: { tag: "tester" },
    client: { channels: { fetch: async (id) => ({ send: async (m) => { if (sendFails) throw new Error("Missing Permissions"); sent.push({ id, ...m }); } }) } },
    isChatInputCommand: is("x"), isMessageContextMenuCommand: is("x"), isButton: is("button"),
    isStringSelectMenu: is("select"), isUserSelectMenu: is("x"), isChannelSelectMenu: is("x"), isModalSubmit: is("modal"),
    reply: see, update: see, editReply: see, showModal: see, deferUpdate: async () => {}, ...props
  });
  return seen.at(-1);
}
const click = (id, roles) => step("button", `ab:${id}`, {}, roles);
const choose = (id, post, roles) => step("select", `ab:site:pick:${id}`, { values: [String(post)] }, roles);
const submit = (id, fields, roles) => step("modal", `ab:site:modal:${id}`, { fields: { getTextInputValue: (k) => fields[k] ?? "", getStringSelectValues: (k) => [fields[k] ?? (k === "status" ? "active" : "none")], getSelectedChannels: () => (fields.discord ? { first: () => ({ id: fields.discord }) } : null) } }, roles);
const values = (form) => form.components.map((l) => (l.component.options ? l.component.options.find((o) => o.default).value : l.component.value ?? ""));


// ---------- the active order (CCN keeps the page's order bar; /site is in Core Systems) ----------
const orders = require("../src/lib/orders/orders");
const siteOrder = require("../src/lib/orders/siteOrder");
const db = require("../src/db/db");
const client = { channels: { cache: new Map([["5", { name: "general" }]]), fetch: async () => null } };
const open = () => issues.filter((i) => i.state === "open");
const newOrder = (type, target, deadlineMs) => {
  db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run();
  siteOrder.forget();
  return orders.createOrder({ type, target, reward: { red: 3, cyan: 1 }, deadlineMs, createdBy: "a" });
};

test("an active order goes on the page once and comes off when it ends", async () => {
  const order = newOrder("image", { channelId: "5" }, 3600e3);
  await Promise.all([siteOrder.sync(client), siteOrder.tick(client)]);
  stale = []; await siteOrder.tick(client); stale = null;
  assert.equal(issues.length, 1, "one issue, however often it looks and even if GitHub's list lags");
  assert.equal(issues[0].title, `Order: #${order.id}`);
  assert.match(issues[0].body, new RegExp(`^<!-- due: \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\dZ -->\\n<!-- order: ${order.id} -->\\nPost an image in #general \\(attach it to your message\\)\\.\\n\\nReward: 3 Red \\+ 1 Cyan$`));
  assert.deepEqual(await site.list(), [], "it isn't offered under Edit or Remove");
  stale = [];
  await orders.endOrder(client, order.id, "ended", "a");
  await siteOrder.tick(client);
  assert.equal(open().length, 0);
});

test("a restart picks up the same order instead of adding another, and clears one that ended meanwhile", async () => {
  const order = newOrder("manual", { task: "Ask <@123> or <@&9> in <#77> <:Red:1>" });
  await siteOrder.tick(client);
  assert.match(issues[0].body, /Ask a member or a role in a channel in the server :Red:\n/);
  assert.doesNotMatch(issues[0].body, /I did it|due:/);
  siteOrder.forget();
  await siteOrder.tick(client);
  assert.equal(issues.length, 1);
  db.prepare("UPDATE orders SET status = 'expired' WHERE id = ?").run(order.id);
  siteOrder.forget();
  await siteOrder.tick(client);
  assert.equal(open().length, 0);
});

test("a new order replaces the last one, and posts about orders by hand are left alone", async () => {
  newOrder("checkin", {});
  issues = [{ number: 1, state: "open", title: "Order: typed by hand", body: "x", user: { login } }];
  await siteOrder.tick(client);
  db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run();
  const next = orders.createOrder({ type: "checkin", target: {}, reward: { red: 1 }, createdBy: "a" });
  await siteOrder.tick(client);
  assert.deepEqual(open().map((i) => i.title), [`Order: #${next.id}`, "Order: typed by hand"]);
});

test("if GitHub is down it says so, waits, and catches up", async () => {
  newOrder("checkin", {});
  failWith = 500;
  assert.match((await siteOrder.sync(client)).problem, /500/);
  failWith = null;
  await siteOrder.tick(client);
  assert.equal(issues.length, 0, "the sweep doesn't hammer GitHub");
  assert.equal((await siteOrder.sync(client)).problem, null);
  assert.equal(open().length, 1);
});

test("an order whose poll isn't made yet, or a bot with no token, leaves the page alone", async () => {
  newOrder("poll", { pending: true, channelId: "5", create: { question: "Q", answers: [], hours: 1 } });
  await siteOrder.tick(client);
  delete process.env.SITE_GITHUB_TOKEN;
  newOrder("checkin", {});
  assert.deepEqual(await siteOrder.sync(client), { connected: false, problem: null });
  process.env.SITE_GITHUB_TOKEN = "test";
  assert.equal(issues.length, 0);
});

test("posting and ending an order from /a says the website followed", async () => {
  newOrder("checkin", {}); db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run(); siteOrder.forget();
  const { setState } = require("../src/lib/hubs/pendingState");
  setState("m", { adminId: "0", type: "checkin", target: {}, reward: { red: 1 }, deadline: "1h" });
  const as = { user: { id: "0", tag: "t" }, client: { channels: { cache: new Map(), fetch: async () => ({ send: async () => ({ channelId: "c", id: "9", url: "u" }), messages: { fetch: async () => null } }) } } };
  assert.match((await step("button", "ab:order:post", as)).content, /posted: u\nIt's on the \[website\]/);
  assert.equal(open().length, 1);
  assert.match((await step("button", "ab:order:confirm:end", as)).content, /Summary posted\.\nIt's off the website too/);
  assert.equal(open().length, 0);
});

test("an order's board colours are picked on its preview and reach its issue", async () => {
  db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run(); siteOrder.forget();
  const { setState } = require("../src/lib/hubs/pendingState");
  setState("m", { adminId: "0", type: "checkin", target: {}, reward: { red: 1 } });
  const as = { user: { id: "0", tag: "t" }, client: { channels: { cache: new Map(), fetch: async () => ({ send: async () => ({ channelId: "c", id: "9", url: "u" }), messages: { fetch: async () => null } }) } } };
  const preview = await step("select", "ab:order:deadline", { ...as, values: ["none"] });
  assert.match(preview.content, /Board colours while it runs: \*\*no front\*\*/);
  const picked = await step("select", "ab:order:front", { ...as, values: ["automatons"] });
  assert.match(picked.content, /\*\*Automatons\*\*/);
  assert.equal(picked.components[0].components[0].options.find((o) => o.default).value, "automatons");
  await step("button", "ab:order:post", as);
  assert.equal(orders.getActiveOrder().front, "automatons");
  assert.match(open()[0].body, /^<!-- order: \d+ -->\n<!-- front: automatons -->\n/);
  assert.deepEqual(await site.list(), [], "the order still isn't a post");
  await step("button", "ab:order:confirm:end", as);
});
