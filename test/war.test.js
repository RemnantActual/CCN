// Runs against a throwaway in-memory database, never data/ccn.sqlite, and a
// stand-in for the website and GitHub: nothing here touches the network.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";
process.env.SITE_GITHUB_TOKEN = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config");
const db = require("../src/db/db");
const tokens = require("../src/lib/tokens");
const orders = require("../src/lib/orders/orders");
const war = require("../src/lib/war");
const warCommand = require("../src/commands/war");
const router = require("../src/events/interactionCreate");

// The site's two files, and the comments posted on the War moves issue.
let state, moves, comments, siteFails, githubFails;
const node = (name, own = "us", tf = null, more = {}) => ({ name, own, hp: 100, them: 0, tf, send: false, need: 0, ...more });
const liveWar = (extra = {}) => ({
  war: "on", paused: false, troops: 100,
  fronts: [{ id: "a", name: "Front 1", color: "#ff4d4d" }],
  nodes: [node("Core Systems"), node("A-01"), node("G-01", "a", null, { send: true, need: 40 })],
  orders: [{ node: "G-01", kind: "take", state: "open" }, { node: "A-01", kind: "hold", state: "done" }],
  feed: [{ text: "newest" }, { text: "second" }, { text: "third" }, { text: "fourth" }],
  rejected: [],
  ...extra
});
global.fetch = async (url, { method = "GET", body } = {}) => {
  if (url.startsWith("https://remnantactual.github.io/")) {
    if (siteFails) return { ok: false, status: siteFails };
    const data = url.includes("front-war.json") ? state : moves;
    return data ? { ok: true, status: 200, json: async () => data } : { ok: false, status: 404 };
  }
  if (githubFails) return { ok: false, status: githubFails };
  assert.equal(method, "POST");
  assert.match(url, /\/repos\/RemnantActual\/MessageBoard\/issues\/7\/comments$/);
  comments.push(JSON.parse(body).body.split("\n").map((l) => JSON.parse(l)));
  return { ok: true, status: 201, json: async () => ({}) };
};
test.beforeEach(() => {
  state = liveWar(); moves = { issue: 7, moves: [] }; comments = []; siteFails = null; githubFails = null;
  db.exec("DELETE FROM war_outbox; DELETE FROM war_chat; DELETE FROM token_balances;");
  warCommand.forget();
});

const COGNIZANT = [config.roles.cognizants], RANDOM = [config.roles.randoms];
// Runs one step through the real router and returns the last thing the user sees.
let nextId = 0;
async function step(kind, customId, props = {}, roles = COGNIZANT, userId = "u1") {
  const seen = [];
  const is = (k) => () => kind === k;
  const see = async (r) => seen.push(r?.toJSON ? r.toJSON() : r);
  await router.execute({
    id: String(++nextId), customId, commandName: "war", guildId: "guild", channelId: "c", message: { id: "m", flags: { has: () => true } },
    member: { roles, user: { id: userId } }, user: { id: userId, tag: "tester" },
    client: { commands: new Map([["war", warCommand]]) },
    isChatInputCommand: is("command"), isMessageContextMenuCommand: is("x"), isButton: is("button"),
    isStringSelectMenu: is("select"), isUserSelectMenu: is("x"), isChannelSelectMenu: is("x"), isModalSubmit: is("modal"),
    reply: see, update: see, editReply: see, showModal: see, deferReply: async () => {}, deferUpdate: async () => {}, ...props
  });
  return seen.at(-1);
}
const slash = (roles) => step("command", undefined, {}, roles);
const click = (id, roles, user) => step("button", id, {}, roles, user);
const sendForm = (nodeText, amount, roles, user) =>
  step("modal", "war:send:modal", { fields: { getTextInputValue: (k) => (k === "node" ? nodeText : amount) } }, roles, user);
const pick = (value, roles, user) => step("select", "war:send:pick", { values: [value] }, roles, user);
const json = (x) => (x?.toJSON ? x.toJSON() : x);
const rows = (screen) => screen.components.map((r) => json(r).components);
const ids = (screen) => rows(screen).flatMap((r) => r.map((c) => c.custom_id ?? c.url));
const text = (screen) => screen.content || screen.embeds?.[0]?.description || "";

// ---------- checks ----------

test("node names and troop counts are checked the way the site reads them", () => {
  assert.deepEqual(["g-01", " A-12 ", "core systems", "outer heaven", "Outer  Heaven"].map(war.nodeName), ["G-01", "A-12", "Core Systems", "Core Systems", "Core Systems"]);
  for (const bad of ["H-01", "G-1", "G-001", "G01", "", "heaven"]) assert.equal(war.nodeName(bad), null, bad);
  assert.deepEqual(["1", "50", "9999"].map(war.troopCount), [1, 50, 9999]);
  for (const bad of ["0", "10000", "1.5", "-3", "ten", ""]) assert.equal(war.troopCount(bad), null, bad);
});

// ---------- /war ----------

test("/war shows the war, privately, with a way to the map", async () => {
  const screen = await slash(RANDOM);
  const embed = json(screen.embeds[0]);
  assert.equal(embed.title, "THE WAR");
  assert.equal(embed.color, 0xff4d4d, "the first open order's front");
  assert.deepEqual(embed.fields.map((f) => [f.name, f.value]), [
    ["We hold", "2/3"], ["Player pool", "100 troops"], ["Major order", "Take G-01"], ["Latest", "• newest\n• second\n• third"]
  ]);
  assert.deepEqual(ids(screen), ["war:send", "war:buy", war.MAP_URL]);
});

test("/war with no war, or a held order with nobody on it, falls back to green", async () => {
  state = liveWar({ orders: [{ node: "A-01", kind: "hold", state: "open" }] });
  assert.equal((await slash()).embeds[0].toJSON().color, 0x4ef08a);
  state = null;
  const screen = await slash();
  assert.equal(screen.embeds[0].toJSON().description, "No war right now.");
  assert.deepEqual(ids(screen), [war.MAP_URL]);
  siteFails = 503;
  assert.match((await slash()).content, /Couldn't load the war\. The website answered 503/);
});

test("a send the rules refused lately shows on /war", async () => {
  state = liveWar({ rejected: [{ at: new Date().toISOString(), move: "send", why: "G-01 can't be reached from our lines." }] });
  assert.deepEqual((await slash()).embeds[0].toJSON().fields.at(-1), { name: "Last failed deployment", value: "G-01 can't be reached from our lines." });
});

// ---------- sending ----------

test("a send is posted as the member's move and answered with a map link", async () => {
  const picker = await click("war:send");
  assert.match(picker.content, /Most urgent first\. The pool has \*\*100\*\* troops/);
  assert.deepEqual(ids(picker), ["war:send:pick", "war:send:type", "war:main", war.MAP_URL]);
  assert.equal((await click("war:send:type")).custom_id, "war:send:modal", "Type a node opens the old form");
  const box = await pick("G-01|40");
  assert.equal(box.custom_id, "war:send:modal:G-01");
  assert.equal(box.components.length, 1, "only the amount is asked");
  assert.equal(box.components[0].components[0].value, "40", "filled in with what the node needs");
  const done = await step("modal", "war:send:modal:G-01", { fields: { getTextInputValue: (k) => (k === "amount" ? "50" : assert.fail("no node box")) } });
  assert.match(done.content, /^Sent 50 troops at G-01\. It shows on the map in a few minutes\.$/, "nothing about the rules");
  assert.deepEqual(ids(done), [war.mapUrl("G-01")]);
  assert.equal(war.mapUrl("G-01"), "https://remnantactual.github.io/MessageBoard/#war/G-01");
  assert.deepEqual(comments, [[["send", { node: "G-01", n: 50, by: "u1" }]]]);
});

test("sending is for Cognizants and up, 30 seconds apart", async () => {
  assert.match((await click("war:send", RANDOM)).content, /requires Cognizants/);
  assert.match((await sendForm("G-01", "5", RANDOM)).content, /requires Cognizants/);
  await sendForm("G-01", "5");
  assert.match((await click("war:send")).content, /send again in \d+ seconds/);
  assert.match((await sendForm("G-01", "5")).content, /send again in \d+ seconds/);
  assert.match((await sendForm("G-01", "5", COGNIZANT, "u2")).content, /^Sent/, "the cooldown is per member");
  assert.equal(comments.length, 2);
});

test("a send that can't work says why and posts nothing", async () => {
  assert.match((await sendForm("H-01", "5")).content, /isn't a node/);
  assert.match((await sendForm("G-01", "0")).content, /whole number of troops/);
  assert.match((await sendForm("F-09", "5")).content, /no node called F-09/);
  assert.match((await sendForm("G-01", "101")).content, /pool has only 100 troops/);
  state = liveWar({ paused: true });
  assert.match((await sendForm("G-01", "5")).content, /The war is paused/);
  state = liveWar({ war: "off" });
  assert.match((await sendForm("G-01", "5")).content, /No war right now/);
  state = liveWar(); moves = null;
  assert.match((await sendForm("G-01", "5")).content, /No war right now/);
  assert.equal(comments.length, 0);
  moves = { issue: 7 }; githubFails = 401;
  assert.match((await sendForm("G-01", "5")).content, /Couldn't send\. .*expired/);
  githubFails = null;
  assert.match((await sendForm("G-01", "5")).content, /^Sent/, "a failed send doesn't start the cooldown");
});

test("the dropdown lists where players can send, most urgent first", async () => {
  state = liveWar({
    nodes: [
      node("Core Systems"), node("A-01"),
      node("B-02", "us", "a", { send: true, them: 6, hp: 40, need: 6 }),
      node("B-03", "us", null, { send: true, hp: 90, need: 4 }),
      node("C-04", "a", "a", { send: true, them: 3, hp: 100, need: 43 }),
      node("C-05", "a", null, { send: true, hp: 20, need: 8 }),
      node("G-01", "a", null, { send: true, need: 40 }),
      node("G-02", "a")
    ]
  });
  const menu = rows(await click("war:send"))[0][0];
  assert.deepEqual(menu.options.map((o) => [o.value, o.label, o.description]), [
    ["G-01|40", "G-01 · Major order", "Front 1 · 100 HP · 40 to take"],
    ["B-02|6", "B-02 · Under attack", "40 HP · 6 enemy troops on it · 6 to clear and repair"],
    ["B-03|4", "B-03 · Hurt", "90 HP · 4 to repair"],
    ["C-05|8", "C-05 · Take it", "Front 1 · 20 HP · 8 to take"],
    ["C-04|43", "C-04 · Take it", "Front 1 · 100 HP · 3 troops on it · 43 to take"]
  ]);
  state = liveWar({ nodes: [node("A-01")] });
  const none = await click("war:send");
  assert.match(none.content, /Nowhere needs troops right now\. You can still type a node/);
  assert.deepEqual(ids(none), ["war:send:type", "war:main", war.MAP_URL]);
  assert.match((await pick("G-01|40", RANDOM)).content, /requires Cognizants/);
});

// ---------- buying ----------

test("troops are bought with tokens at the configured price", async () => {
  tokens.grant("u1", "spectrum", 3, { reason: "test" });
  tokens.grant("u1", "red", 1, { reason: "test" });
  const pick = await click("war:buy");
  assert.match(pick.content, /Full Spectrum: 50 troops/);
  assert.deepEqual(rows(pick)[0].map((c) => [c.custom_id, c.disabled]), [["war:buy:tok:red", false], ["war:buy:tok:green", true], ["war:buy:tok:blue", true]]);
  assert.match((await click("war:buy:tok:spectrum")).content, /1 → \*\*50 troops\*\*/);
  const more = await click("war:buy:step:spectrum:1:5");
  assert.match(more.content, /3 → \*\*150 troops\*\*/, "the stepper stops at what they have");
  assert.equal(rows(more)[1][0].custom_id, "war:buy:ok:spectrum:3");
  assert.match((await click("war:buy:ok:spectrum:3")).content, /^Bought 150 troops/);
  assert.equal(tokens.getBalance("u1", "spectrum"), 0);
  assert.deepEqual(comments, [[["earn", { kind: "buy", n: 150, by: "u1" }]]]);
  assert.match((await click("war:buy:ok:spectrum:1")).content, /don't have that many/);
  assert.match((await click("war:buy", RANDOM)).content, /requires Cognizants/);
});

test("a buy that doesn't go through gives the tokens back", async () => {
  tokens.grant("u1", "red", 2, { reason: "test" });
  githubFails = 500;
  assert.match((await click("war:buy:ok:red:2")).content, /Couldn't buy\. GitHub answered 500\. Your tokens are back/);
  githubFails = null; moves = null;
  assert.match((await click("war:buy:ok:red:2")).content, /No war right now\. Your tokens are back/);
  state = liveWar({ paused: true }); moves = { issue: 7 };
  assert.match((await click("war:buy:ok:red:2")).content, /paused\. Nothing was bought/);
  assert.equal(tokens.getBalance("u1", "red"), 2);
  assert.equal(comments.length, 0);
});

// ---------- earnings ----------

const outbox = () => db.prepare("SELECT move FROM war_outbox ORDER BY id").all().map((r) => JSON.parse(r.move));

test("earnings wait, then go out together in one comment", async () => {
  war.earnCheckin(); war.earnOrder(); war.earnCheckin();
  await war.tick();
  assert.deepEqual(comments, [[["earn", { kind: "checkin" }], ["earn", { kind: "order" }], ["earn", { kind: "checkin" }]]]);
  assert.deepEqual(outbox(), []);
  await war.tick();
  assert.equal(comments.length, 1, "nothing left to send");
});

test("earnings wait out GitHub being down, and are dropped when there's no war to earn for", async () => {
  war.earnOrder();
  githubFails = 502;
  await war.tick();
  assert.equal(outbox().length, 1);
  githubFails = null;
  await war.tick();
  assert.equal(comments.length, 1);
  war.earnOrder(); state = liveWar({ paused: true });
  await war.tick();
  war.earnOrder(); state = null;
  await war.tick();
  assert.deepEqual([comments.length, outbox().length], [1, 0]);
});

test("chat is counted per hour and sent once the hour is over, capped at 500", () => {
  const hour = (h) => Date.parse(`2026-12-18T${h}:30:00Z`);
  db.prepare("INSERT INTO war_chat (hour, count) VALUES (?, ?), (?, ?), (?, ?)").run(war.hourOf(hour(10)), 12, war.hourOf(hour(11)), 900, war.hourOf(hour(12)), 4);
  war.rollChat(hour(12));
  assert.deepEqual(outbox(), [["earn", { kind: "chat", count: 12 }], ["earn", { kind: "chat", count: 500 }]]);
  assert.deepEqual(db.prepare("SELECT hour, count FROM war_chat").all(), [{ hour: "2026-12-18T12", count: 4 }], "the hour that's still going stays");
  war.countChat(); war.countChat();
  assert.equal(db.prepare("SELECT count FROM war_chat WHERE hour = ?").get(war.hourOf()).count, 2);
});

test("an order completion earns once, however often it's recorded", () => {
  db.prepare("UPDATE orders SET status = 'ended' WHERE status = 'active'").run();
  const order = orders.createOrder({ type: "checkin", target: {}, reward: { red: 1 }, createdBy: "a" });
  orders.recordCompletion(order, "m1");
  orders.recordCompletion(order, "m1");
  orders.recordCompletion(order, "m2");
  assert.deepEqual(outbox(), [["earn", { kind: "order" }], ["earn", { kind: "order" }]]);
});
