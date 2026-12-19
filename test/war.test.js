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
war.postSoonAfter(null); // tests post with war.tick(); one test turns the quick post back on
const warCommand = require("../src/commands/war");
const warAlerts = require("../src/lib/warAlerts");
const router = require("../src/events/interactionCreate");

// The site's files, the comments posted on the War moves issue, and what GitHub answers to reads:
// the rules (engine, war/front.js) and the issue's comments. With no engine, reads answer 404, so
// getWar falls back to front-war.json (state).
let state, moves, snap, comments, siteFails, githubFails, engine, issueComments, reads;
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
    const data = url.includes("front-war.json") ? state : url.includes("front-snap.json") ? snap : moves;
    return data ? { ok: true, status: 200, json: async () => data } : { ok: false, status: 404 };
  }
  if (method === "GET") {
    const path = url.replace("https://api.github.com/repos/RemnantActual/MessageBoard/", "");
    reads.push(path);
    if (path === "contents/war/front.js?ref=main" && engine) return { ok: true, status: 200, text: async () => engine };
    const page = path.match(/^issues\/7\/comments\?since=[^&]+&per_page=100&page=(\d+)$/)?.[1];
    if (page && issueComments) return { ok: true, status: 200, json: async () => issueComments.slice((page - 1) * 100, page * 100) };
    return { ok: false, status: 404 };
  }
  if (githubFails) return { ok: false, status: githubFails };
  assert.equal(method, "POST");
  assert.match(url, /\/repos\/RemnantActual\/MessageBoard\/issues\/7\/comments$/);
  comments.push(JSON.parse(body).body.split("\n").map((l) => JSON.parse(l)));
  return { ok: true, status: 201, json: async () => ({}) };
};
test.beforeEach(() => {
  state = liveWar(); moves = { issue: 7, moves: [] }; snap = null; comments = []; siteFails = null; githubFails = null;
  engine = null; issueComments = null; reads = [];
  war.forgetLive();
  db.exec("DELETE FROM war_outbox; DELETE FROM war_chat; DELETE FROM war_alerts; DELETE FROM token_balances;");
  warCommand.forget();
  config.war.alertChannel = "";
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
const outbox = () => db.prepare("SELECT move FROM war_outbox ORDER BY id").all().map((r) => JSON.parse(r.move));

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
  assert.match(done.content, /^Sent 50 troops at G-01\. It shows on the map within a minute\.$/, "nothing about the rules");
  assert.deepEqual(ids(done), [war.mapUrl("G-01")]);
  assert.equal(war.mapUrl("G-01"), "https://remnantactual.github.io/MessageBoard/#war/G-01");
  assert.deepEqual(comments, [], "queued, not posted yet");
  assert.deepEqual(outbox(), [["send", { node: "G-01", n: 50, by: "u1" }]]);
});

test("queued sends go out with earnings in one comment, and come off the pool players see", async () => {
  await sendForm("G-01", "30");
  await sendForm("G-01", "25", COGNIZANT, "u2");
  assert.equal(war.queuedSends(), 55);
  assert.equal(war.freePool(state), 45);
  assert.deepEqual(json((await slash()).embeds[0]).fields[1], { name: "Player pool", value: "45 troops", inline: true });
  assert.match((await click("war:send", COGNIZANT, "u3")).content, /The pool has \*\*45\*\* troops/);
  assert.match((await sendForm("G-01", "46", COGNIZANT, "u3")).content, /^The pool has only 45 troops not already on their way\. Nothing was sent\./);
  war.earnCheckin();
  await war.tick();
  assert.deepEqual(comments, [[["send", { node: "G-01", n: 30, by: "u1" }], ["send", { node: "G-01", n: 25, by: "u2" }], ["earn", { kind: "checkin" }]]]);
  assert.equal(war.freePool(state), 100, "the site's pool takes over once they're posted");
});

test("sending is for Cognizants and up, 30 seconds apart", async () => {
  assert.match((await click("war:send", RANDOM)).content, /requires Cognizants/);
  assert.match((await sendForm("G-01", "5", RANDOM)).content, /requires Cognizants/);
  await sendForm("G-01", "5");
  assert.match((await click("war:send")).content, /send again in \d+ seconds/);
  assert.match((await sendForm("G-01", "5")).content, /send again in \d+ seconds/);
  assert.match((await sendForm("G-01", "5", COGNIZANT, "u2")).content, /^Sent/, "the cooldown is per member");
  assert.equal(outbox().length, 2);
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
  moves = { issue: 7 };
  const saved = process.env.SITE_GITHUB_TOKEN;
  delete process.env.SITE_GITHUB_TOKEN;
  try {
    assert.match((await sendForm("G-01", "5")).content, /^Couldn't send\. The war isn't connected\. Add `WAR_GITHUB_TOKEN`/);
  } finally {
    process.env.SITE_GITHUB_TOKEN = saved;
  }
  siteFails = 503;
  assert.match((await sendForm("G-01", "5")).content, /^Couldn't send\. The website answered 503/);
  siteFails = null;
  assert.deepEqual([comments.length, outbox().length], [0, 0]);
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

test("an ally's node under attack is offered as one to help hold; a neutral one is one to take", async () => {
  state = liveWar({
    fronts: [{ id: "a", name: "Front 1", color: "#ff4d4d" }, { id: "b", name: "Blue Pact", color: "#1ff2ff", side: "friend" }, { id: "n", name: "Grey Port", color: "#c7cfe0", side: "neutral" }],
    orders: [],
    nodes: [
      node("Core Systems"),
      node("B-02", "us", null, { send: true, hp: 90, need: 4 }),
      node("D-02", "b", "b", { send: true, them: 30, hp: 70, atk: 20, af: "a", need: 32 }),
      node("D-03", "b", "b", { send: true, them: 30, hp: 95, need: 2 }),
      node("C-04", "a", "a", { send: true, them: 3, need: 43 }),
      node("C-06", "n", "n", { send: true, them: 5, need: 45 })
    ]
  });
  const menu = rows(await click("war:send"))[0][0];
  assert.deepEqual(menu.options.map((o) => [o.value, o.label, o.description]), [
    ["D-02|32", "D-02 · Help our ally", "Blue Pact (ally) · 70 HP · Front 1 attacking with 20 · 32 to save"],
    ["B-02|4", "B-02 · Hurt", "90 HP · 4 to repair"],
    ["D-03|2", "D-03 · Help our ally", "Blue Pact (ally) · 95 HP · 2 to repair"],
    ["C-04|43", "C-04 · Take it", "Front 1 · 100 HP · 3 troops on it · 43 to take"],
    ["C-06|45", "C-06 · Take it", "Grey Port (neutral) · 100 HP · 5 troops on it · 45 to take"]
  ]);
  assert.equal(war.isAlly(state, state.nodes[4]), false);
  assert.equal(war.isAlly(state, state.nodes[5]), false, "neutral isn't an ally");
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

// ---------- alerts ----------

let posts, postFails;
const client = { channels: { fetch: async () => ({ send: async (m) => { if (postFails) throw new Error(postFails); posts.push(m); } }) } };
const ago = (now, h) => new Date(now - h * 3600000).toISOString();
const alertText = (m) => json(m.embeds[0]).description;
const quietWarn = async (fn) => {
  const warned = [], warn = console.warn;
  console.warn = (...a) => warned.push(a.join(" "));
  try { await fn(); } finally { console.warn = warn; }
  return warned;
};
test.beforeEach(() => { posts = []; postFails = null; });

test("alerts: the first poll only remembers, then news is posted once, and old or minor lines are skipped", async () => {
  const now = Date.now();
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 0, "off while alertChannel is empty");
  config.war.alertChannel = "alerts";
  state = liveWar({ feed: [{ at: ago(now, 0.5), kind: "loss", text: "We lost B-02." }] });
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 0, "the first run is silent");
  state.feed = [
    { at: ago(now, 0.1), kind: "alert", text: "Front 1 is hitting G-01." },
    { at: ago(now, 0.2), kind: "earn", text: "+3 troops to the player pool (chat)." },
    { at: ago(now, 4), kind: "win", text: "We took C-03." },
    ...state.feed
  ];
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 1);
  const embed = json(posts[0].embeds[0]);
  assert.deepEqual([embed.title, embed.color, embed.url, embed.description], ["WAR ALERT", 0xff4d4d, war.MAP_URL, "• Front 1 is hitting G-01."]);
  assert.deepEqual(ids(posts[0]), ["war:alert:G-01", war.MAP_URL]);
  await warAlerts.poll(client, now);
  state = liveWar({ war: "off", feed: [{ at: ago(now, 0), kind: "alert", text: "Something" }] });
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 1, "nothing twice, and nothing with no war on");
});

test("alerts: a node about to fall alerts once per threat", async () => {
  config.war.alertChannel = "alerts";
  const now = Date.now(), risk = (eta) => node("B-02", "us", "a", { them: 30, hp: 20, eta, need: 38, send: true });
  state = liveWar();
  await warAlerts.poll(client, now);
  state = liveWar({ nodes: [...liveWar().nodes, risk(5)] });
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 0, "5h is past alertFallHours");
  state.nodes[3] = risk(2);
  await warAlerts.poll(client, now);
  assert.equal(alertText(posts[0]), "• ⚠️ B-02 falls in 2h. Front 1 has 30 troops on it; it needs 38 to clear.");
  assert.deepEqual(ids(posts[0]), ["war:alert:B-02", war.MAP_URL]);
  await warAlerts.poll(client, now);
  state.nodes[3] = risk(null);
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 1);
  state.nodes[3] = risk(1);
  await warAlerts.poll(client, now);
  assert.equal(posts.length, 2, "a new threat after it was safe alerts again");
});

test("alerts: a failed post is tried again next minute, and said once", async () => {
  config.war.alertChannel = "alerts";
  const now = Date.now();
  state = liveWar({ feed: [] });
  await warAlerts.poll(client, now);
  state.feed = [{ at: ago(now, 0), kind: "clash", text: "Fronts clash at C-04." }];
  postFails = "Missing Access";
  const warned = await quietWarn(async () => { await warAlerts.poll(client, now); await warAlerts.poll(client, now); });
  assert.deepEqual(warned, ["War alerts failed: Missing Access"]);
  postFails = null;
  await warAlerts.poll(client, now);
  assert.equal(alertText(posts[0]), "• Fronts clash at C-04.");
});

test("an alert shows the last 10 lines and buttons for up to 5 nodes players can send to", () => {
  const names = ["A-01", "A-02", "A-03", "A-04", "A-05", "A-06", "B-01"];
  const s = liveWar({ nodes: [...names.map((n) => node(n, "us", null, { send: n !== "A-02" })), node("Core Systems", "us", null, { send: true })] });
  const lines = [...names.map((n) => `Hit at ${n}.`), "Core Systems is hit.", "x", "y", "z", "last"];
  const m = warAlerts.message(s, lines);
  const desc = json(m.embeds[0]).description.split("\n");
  assert.equal(desc.length, 11);
  assert.deepEqual([desc[0], desc.at(-2), desc.at(-1)], ["• Hit at A-03.", "• last", "…and 2 more on the map."]);
  assert.deepEqual(rows(m)[0].map((b) => [b.custom_id, b.label]), ["A-01", "A-03", "A-04", "A-05", "A-06"].map((n) => [`war:alert:${n}`, `Send troops to ${n}`]));
});

// ---------- alert buttons ----------

const ours = () => node("B-02", "us", "a", { them: 6, hp: 84, eta: 2, need: 13, send: true });
const alertWar = (extra = {}) => liveWar({ nodes: [...liveWar().nodes, ours()], ...extra });
const labels = (screen) => rows(screen)[0].map((b) => [b.label, b.style]);

test("an alert button offers amounts capped at 30% of the free pool", async () => {
  state = alertWar();
  const enemy = await click("war:alert:G-01");
  assert.equal(enemy.content, "**G-01** (Front 1) · 100 HP\nIt needs **40**. From an alert you can send up to **30** (30% of the pool's 100).");
  assert.deepEqual(labels(enemy), [["Send 8", 2], ["Send 15", 2], ["Send 30 (max)", 2]]);
  assert.deepEqual(ids(enemy), ["war:alert:go:G-01:8", "war:alert:go:G-01:15", "war:alert:go:G-01:30", "war:alert:other:G-01", war.mapUrl("G-01")]);
  const mine = await click("war:alert:B-02");
  assert.match(mine.content, /^\*\*B-02\*\* · 84 HP · Front 1 has 6 troops on it · falls in 2h\nIt needs \*\*13\*\*\./);
  assert.deepEqual(labels(mine), [["Send 8", 2], ["Send 13 (all it needs)", 4], ["Send 15", 2], ["Send 30 (max)", 2]]);
  assert.match((await click("war:alert:G-01", RANDOM)).content, /requires Cognizants/);
});

test("sending from an alert queues it, and a pool that changed refuses an amount over the new cap", async () => {
  state = alertWar();
  const done = await click("war:alert:go:G-01:30");
  assert.equal(done.content, "Sent 30 troops at G-01. It shows on the map within a minute.");
  assert.deepEqual(outbox(), [["send", { node: "G-01", n: 30, by: "u1" }]]);
  assert.match((await click("war:alert:B-02")).content, /send again in \d+ seconds/);
  assert.match((await click("war:alert:go:B-02:8")).content, /send again in \d+ seconds/);
  const changed = await click("war:alert:go:G-01:30", COGNIZANT, "u2");
  assert.match(changed.content, /^The pool changed: from an alert you can send up to 21 now\.\n\n\*\*G-01\*\*/);
  assert.equal(outbox().length, 1);
  const box = await click("war:alert:other:G-01", COGNIZANT, "u2");
  assert.equal(box.custom_id, "war:alert:modal:G-01");
  const other = (amount, user) => step("modal", "war:alert:modal:G-01", { fields: { getTextInputValue: () => amount } }, COGNIZANT, user);
  assert.match((await other("ten", "u2")).content, /whole number of troops/);
  assert.match((await other("22", "u2")).content, /^The pool changed: from an alert you can send up to 21/);
  assert.equal((await other("20", "u2")).content, "Sent 20 troops at G-01. It shows on the map within a minute.");
  assert.equal(war.queuedSends(), 50);
});

test("an alert button says why when nothing can be sent", async () => {
  state = alertWar({ paused: true });
  assert.equal((await click("war:alert:G-01")).content, "The war is paused. Nothing can be sent.");
  state = alertWar();
  assert.equal((await click("war:alert:A-01")).content, "A-01 doesn't need troops right now.");
  assert.equal((await click("war:alert:F-09")).content, "There's no node called F-09 on the map.");
  state = alertWar({ war: "off" });
  assert.equal((await click("war:alert:go:G-01:5")).content, "No war right now. Nothing can be sent.");
  state = alertWar({ troops: 3 });
  const tiny = await click("war:alert:G-01");
  assert.equal(tiny.content, "**G-01** (Front 1) · 100 HP\nThe pool has 3 troops: too few to send from an alert. `/war` can still send them.");
  assert.deepEqual(ids(tiny), [war.mapUrl("G-01")]);
  assert.equal(outbox().length, 0);
});

// ---------- the war, replayed live ----------

// A stand-in for the site's war/front.js: UMD like the real one; the pool is the sum of earn moves.
const ENGINE = `(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.FrontWar = make();
})(this, function () {
  const replay = (moves, now) => (moves.some((m) => m[0] === "start") ? { now, moves, snap: null } : null);
  const resume = (snap, moves, now) => { const s = replay(moves, now); if (s) s.snap = snap && snap.at; return s; };
  const view = (s) => ({
    war: "on", paused: false, troops: s.moves.filter((m) => m[0] === "earn").reduce((a, m) => a + m[2].n, 0),
    at: new Date(s.now).toISOString(), snap: s.snap, played: s.moves.map((m) => m[0] + "@" + m[1]),
    fronts: [], nodes: [], orders: [], feed: [], rejected: []
  });
  return { replay, resume, view };
});`;

test("the war is replayed live: saved moves up to the cut, then the issue's comments, each once", async () => {
  const T = Date.parse("2026-12-19T04:00:00Z"), at = (min) => new Date(T + min * 60000).toISOString();
  engine = ENGINE;
  snap = { rules: 3, at: T - 15 * 60000 };
  moves = { issue: 7, at: at(0), moves: [["start", at(-120), {}], ["earn", at(-30), { n: 5 }], ["earn", at(-5), { n: 7 }]] };
  const by = (login, min, body) => ({ user: { login }, created_at: at(min), body });
  const filler = Array.from({ length: 99 }, (_, k) => by("someone", -10, `["earn",{"n":${k}}]`));
  issueComments = [
    ...filler,
    by("RemnantActual", -5, '["earn",{"n":7}]\n["lock",{"id":"x"}]\nnot a move\n[broken'),
    by("RemnantActual", -20, '["earn",{"n":1000}]'), // before the cut: the saved moves already have what came before it
    by("RemnantActual", 3, '["earn",{"n":20}]\n["unlock",{"id":"x"}]')
  ];
  const s = await war.getWar(T + 5 * 60000);
  assert.equal(s.troops, 32, "5 saved + 7 and 20 from comments, not 7 twice");
  assert.deepEqual(s.played, ["start@" + at(-120), "earn@" + at(-30), "earn@" + at(-5), "earn@" + at(3)]);
  assert.equal(s.snap, snap.at, "carries on from the site's snapshot");
  assert.deepEqual(reads, [
    "contents/war/front.js?ref=main",
    `issues/7/comments?since=${at(-15)}&per_page=100&page=1`,
    `issues/7/comments?since=${at(-15)}&per_page=100&page=2`
  ]);
  assert.deepEqual(war.movesFrom([by("RemnantActual", 1, '["send",{"node":"G-01","n":5}]'), by("x", 1, '["earn",{}]')], T), [["send", at(1), { node: "G-01", n: 5 }]]);

  reads = [];
  await war.getWar(T + 5 * 60000 + 10000);
  assert.deepEqual(reads, [], "reused for 15 seconds");
  await war.getWar(T + 5 * 60000 + 20000);
  assert.equal(reads.filter((r) => r.startsWith("contents/")).length, 0, "the rules are kept for 10 minutes");
  assert.equal(reads.filter((r) => r.startsWith("issues/")).length, 2, "the comments are read again");
  reads = [];
  await war.postMoves([["earn", { kind: "checkin" }]]);
  await war.getWar(T + 5 * 60000 + 21000);
  assert.ok(reads.length, "a post clears it");
});

test("the war falls back to the site's copy when it can't be replayed, and says so once", async () => {
  moves = { issue: 7, at: new Date().toISOString(), moves: [] };
  const warned = await quietWarn(async () => {
    assert.equal((await war.getWar()).troops, 100);
    assert.equal((await war.getWar()).troops, 100);
  });
  assert.deepEqual(warned, ["Couldn't replay the war, using the site's copy: GitHub answered 404 for contents/war/front.js."]);
  engine = "module.exports = { replay: 1 };";
  war.forgetLive();
  assert.match((await quietWarn(() => war.getWar()))[0], /the site's war rules didn't load/i);
  moves = { issue: 7, moves: [] };
  assert.deepEqual(await quietWarn(() => war.getWar()), [], "no saved moves to replay from: the site's copy, quietly");
});

// ---------- the map, signed in ----------

const warPass = require("../src/lib/warPass");
const warMailbox = require("../src/lib/warMailbox");
const MAIL = "123456789012345678";
// A stand-in for the mailbox channel and its webhook.
const edits = [], deletes = [];
const hook = {
  id: "h1", token: "tok", name: "War map", owner: { id: "bot" },
  editMessage: async (id, { content }) => { edits.push([id, JSON.parse(content)]); },
  deleteMessage: async (id) => { deletes.push(id); }
};
const mailChannel = { name: "war-map", fetchWebhooks: async () => [], createWebhook: async () => hook, messages: { fetch: async () => new Map([["old", { id: "old", webhookId: "h1" }], ["x", { id: "x", webhookId: null }]]) } };
const members = { u1: { roles: COGNIZANT, user: { id: "u1" } }, u2: { roles: RANDOM, user: { id: "u2" } } };
const bot = { user: { id: "bot" }, channels: { fetch: async () => mailChannel }, guilds: { cache: { get: () => ({ members: { fetch: async (id) => members[id] ?? Promise.reject(new Error("unknown")) } }) } } };
const linkOf = (screen) => rows(screen).flat().find((c) => c.label === "Open the map signed in")?.url;
const fromLink = (url) => JSON.parse(Buffer.from(url.split("/signin/")[1], "base64url").toString());
const passFor = (id) => warPass.sign({ id, name: id });

test("/war gives Cognizants a signed link to the map, carrying the mailbox webhook", async () => {
  assert.equal(linkOf(await slash()), undefined, "off without a mailChannel");
  config.war.mailChannel = MAIL;
  try {
    assert.equal(linkOf(await slash(RANDOM)), undefined, "not for Randoms");
    const url = linkOf(await step("command", undefined, { client: { ...bot, commands: new Map([["war", warCommand]]) } }));
    assert.ok(url.startsWith(`${war.MAP_URL}/signin/`) && url.length < 512);
    const { hook: path, pass } = fromLink(url);
    assert.equal(path, "h1/tok");
    assert.deepEqual(warPass.verify(pass), { id: "u1", name: "tester", expires: warPass.verify(pass).expires });
    assert.equal(warPass.verify(pass, Date.now() + warPass.TTL_MS + 1000), null, "runs out");
    const [body, sig] = pass.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), u: "u2" })).toString("base64url");
    assert.equal(warPass.verify(`${forged}.${sig}`), null, "can't be changed");
    warPass.signOutAll();
    assert.equal(warPass.verify(pass), null, "signing everyone out ends it");
  } finally {
    config.war.mailChannel = "";
  }
});

test("the map's requests get the same checks and moves as /war", async () => {
  let t = Date.now();
  const handle = warMailbox.create({ getMember: async (id) => members[id] ?? null, now: () => t });
  const ask = (op, more = {}, id = "u1") => handle({ v: 1, op, pass: passFor(id), ...more });

  assert.deepEqual(await handle({ v: 1, op: "me", pass: "nonsense.sig" }), { status: 401, error: "Your sign-in has run out. In the Discord, type /war and press Open the map signed in." });
  assert.equal((await ask("delete")).status, 400);

  tokens.grant("u1", "red", 2, { reason: "test" });
  const me = await ask("me");
  assert.deepEqual([me.name, me.allowed, me.closed, me.pool, me.wait], ["u1", true, null, 100, 0]);
  assert.deepEqual(me.tokens.find((x) => x.key === "red"), { key: "red", label: "Red", troops: 15, have: 2 });

  assert.deepEqual(await ask("send", { node: "g-01", n: 40 }), { status: 200, ok: true, text: "Sent 40 troops at G-01. It shows on the map within a minute." });
  assert.deepEqual(outbox(), [["send", { node: "G-01", n: 40, by: "u1" }]]);
  assert.match((await ask("send", { node: "G-01", n: 5 })).text, /send again in \d+ seconds/, "the same cooldown as /war");
  assert.match((await click("war:send")).content, /send again in \d+ seconds/, "shared with Discord");
  assert.equal((await ask("me")).pool, 60, "less what's on its way");
  assert.equal((await ask("send", { node: "H-01", n: 5 })).error, "That isn't a node.");
  assert.match((await ask("send", { node: "G-01", n: 0 })).error, /whole number/);

  assert.equal((await ask("me", {}, "u2")).allowed, false, "Randoms can look");
  assert.deepEqual(await ask("send", { node: "G-01", n: 5 }, "u2"), { status: 403, error: "Sending and buying need Cognizants or above." });
  assert.match((await ask("send", { node: "G-01", n: 5 }, "u9")).error, /not in the Outer Heaven Discord/);

  assert.match((await ask("buy", { token: "red", amount: 2 })).text, /^Bought 30 troops for the player pool with 2 Red\./);
  assert.deepEqual(comments, [[["earn", { kind: "buy", n: 30, by: "u1" }]]]);
  assert.deepEqual(await ask("buy", { token: "red", amount: 1 }), { status: 200, ok: false, text: "You don't have that many anymore." });
  assert.equal((await ask("buy", { token: "red", amount: 101 })).status, 400);
  assert.match((await ask("buy", { token: "gold", amount: 1 })).text, /can't be bought/);

  t += 61000;
  const many = [];
  for (let k = 0; k < 31; k++) many.push((await ask("me")).status);
  assert.deepEqual([many[29], many[30]], [200, 429], "30 a minute each");
});

test("the mailbox answers requests by editing them, clears junk, and won't act on stale ones", async () => {
  config.war.mailChannel = MAIL;
  try {
    await warMailbox.start(bot);
    assert.deepEqual(deletes.splice(0), ["old"], "what was left from before is cleared");
    const msg = (content, age = 0) => ({ id: `m${++nextId}`, webhookId: "h1", content, createdTimestamp: Date.now() - age });
    assert.equal(warMailbox.isMailbox({ webhookId: "other" }), false);
    const req = msg(JSON.stringify({ v: 1, op: "send", pass: passFor("u1"), node: "G-01", n: 5 }));
    assert.equal(warMailbox.isMailbox(req), true);
    await warMailbox.onMessage(req);
    assert.deepEqual(edits.at(-1), [req.id, { re: 1, status: 200, ok: true, text: "Sent 5 troops at G-01. It shows on the map within a minute." }]);
    const junk = msg("hello @everyone");
    await warMailbox.onMessage(junk);
    assert.deepEqual(deletes, [junk.id]);
    const late = msg(JSON.stringify({ v: 1, op: "send", pass: passFor("u3"), node: "G-01", n: 5 }), 3 * 60000);
    await warMailbox.onMessage(late);
    assert.equal(edits.at(-1)[1].status, 408);
    assert.equal(outbox().length, 1, "only the fresh one was queued");
  } finally {
    config.war.mailChannel = "";
  }
});

test("a send goes out a few seconds after it's made, with any others made meanwhile", async () => {
  war.postSoonAfter(30);
  try {
    war.queueSend("G-01", 5, "u1");
    war.queueSend("G-01", 6, "u2");
    assert.deepEqual(comments, [], "not straight away");
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(comments, [[["send", { node: "G-01", n: 5, by: "u1" }], ["send", { node: "G-01", n: 6, by: "u2" }]]]);
    assert.equal(war.queuedSends(), 0);
  } finally {
    war.postSoonAfter(null);
  }
});

test("the map's check-in carries the moves posted since the page's last, while they fit", async () => {
  const T = Date.now(), at = (min) => new Date(T + min * 60000).toISOString(), ms = (min) => Date.parse(at(min));
  engine = ENGINE;
  moves = { issue: 7, at: at(-1), moves: [["start", at(-120), {}]] }; // cut: 16 minutes ago
  const by = (min, body) => ({ user: { login: "RemnantActual" }, created_at: at(min), body });
  issueComments = [by(-10, '["earn",{"n":1}]'), by(-2, '["send",{"node":"G-01","n":5,"by":"u1"}]')];
  assert.equal(await war.movesAfter(ms(-20)), null, "from before the comments it read: the page reads GitHub");
  assert.deepEqual(await war.movesAfter(ms(-12)), [["earn", at(-10), { n: 1 }], ["send", at(-2), { node: "G-01", n: 5, by: "u1" }]]);
  assert.deepEqual(await war.movesAfter(ms(-10)), [["send", at(-2), { node: "G-01", n: 5, by: "u1" }]], "only what's newer");

  const handle = warMailbox.create({ getMember: async (id) => members[id] ?? null });
  const me = (after) => handle({ v: 1, op: "me", pass: passFor("u1"), after });
  assert.deepEqual((await me(ms(-10))).moves, [["send", at(-2), { node: "G-01", n: 5, by: "u1" }]]);
  assert.equal("moves" in (await me()), false, "only when asked");
  assert.equal((await me(ms(-20))).more, true);
  issueComments = Array.from({ length: 60 }, (_, k) => by(-3, `["earn",{"kind":"chat","count":${k}}]`));
  war.forgetLive();
  const big = await me(ms(-10));
  assert.deepEqual([big.more, big.moves], [true, undefined], "too many for one Discord message: the page reads GitHub");
});
