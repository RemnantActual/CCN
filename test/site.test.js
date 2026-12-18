process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";
process.env.SITE_GITHUB_TOKEN = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config");
const site = require("../src/lib/site");
const songs = require("../src/lib/songs");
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
test.beforeEach(() => { issues = []; login = "RemnantActual"; failWith = null; stale = null; sent = []; sendFails = false; site.forget(); songs.forget(); clearState("m"); });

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

test("Site opens from /a with its actions and a way back", async () => {
  const screen = await click("main:site");
  assert.deepEqual(screen.components.flatMap((r) => r.components.map((c) => c.custom_id ?? c.url)),
    ["ab:site:notice", "ab:site:announce", "ab:site:project", "ab:site:song", "ab:site:lore", "ab:site:edit", "ab:site:remove", "ab:site:front", site.PAGE_URL, "ab:main:back"]);
  assert.match(screen.content, /No order is active/);
  assert.match(screen.content, /No front is up/);
});

test("notice and announcement are posted as issues", async () => {
  assert.equal((await click("site:notice")).custom_id, "ab:site:modal:notice");
  assert.match((await submit("notice", { body: "Servers down tonight" })).content, /^Done/);
  assert.match((await submit("announce", { title: "Game night", body: "Saturday, @everyone" })).content, /^Done/);
  assert.deepEqual(issues.map((i) => i.title), ["Game night", "Notice"]);
  assert.doesNotMatch(issues[0].body, /@everyone/, "no GitHub account gets pinged");
});

test("edit prefills the original text and saves over it", async () => {
  await submit("announce", { title: "Game night", body: "Ask @someone" });
  await click("site:edit");
  assert.deepEqual(values(await choose("edit", 1)), ["Game night", "Ask @someone", "none", "none", ""]);
  await submit("edit", { title: "Game night moved", body: "Sunday" });
  assert.deepEqual([issues[0].title, issues[0].body], ["Game night moved", "Sunday"]);
});

test("colour and Discord formatting are stored for GitHub and come back as typed", async () => {
  const body = "__under__ and __**both**__\n-# small\n`__code__` https://a.com/x__y__z\n```\n__init__\n```";
  await submit("notice", { body, color: "red" });
  assert.equal(issues[0].body,
    "<!-- color: red -->\n<ins>under</ins> and <ins>**both**</ins>\n<sub>small</sub>\n`__code__` https://a.com/x__y__z\n```\n__init__\n```");
  await click("site:edit");
  assert.deepEqual(values(await choose("edit", 1)), [body, "red"]);
  await submit("edit-notice", { body: "plain" });
  assert.equal(issues[0].body, "plain", "switching to no colour removes it");
});

test("a notice stays a notice when edited, wherever its text was", async () => {
  issues = [{ number: 1, state: "open", title: "Notice: typed on GitHub", body: null, user: { login } }];
  await click("site:edit");
  const form = await choose("edit", 1);
  assert.deepEqual(values(form), ["typed on GitHub", "none"]);
  assert.equal(form.custom_id, "ab:site:modal:edit-notice");
  await submit("edit-notice", { body: "new text" });
  assert.deepEqual([issues[0].title, issues[0].body], ["Notice", "new text"]);
});

test("an announcement that only starts with the word notice isn't one", async () => {
  await submit("announce", { title: "Notice board rules", body: "x" });
  assert.equal((await site.list())[0].isNotice, false);
});

test("remove closes the issue, and the list offers only what's up", async () => {
  assert.match((await click("site:remove")).content, /nothing on the page/);
  await submit("announce", { title: "Old", body: "x" });
  await submit("announce", { title: "Keep", body: "x" });
  await click("site:remove");
  assert.match((await choose("remove", 1)).content, /Taken down/);
  assert.equal(issues.find((i) => i.number === 1).state, "closed");
  const list = await click("site:remove");
  assert.deepEqual(list.components[0].components[0].options.map((o) => o.label), ["Keep"]);
});

test("below Council nothing works", async () => {
  await submit("announce", { title: "Post", body: "x" });
  for (const r of [await click("main:site", TRUSTED), await click("site:notice", TRUSTED), await click("site:remove", TRUSTED),
    await choose("remove", 1, TRUSTED), await submit("notice", { body: "x" }, TRUSTED)]) assert.match(r.content, /requires/);
  assert.deepEqual(issues.map((i) => i.state), ["open"]);
});

test("a failed post hands the text back and says why", async () => {
  failWith = 401;
  const r = await submit("announce", { title: "T", body: "my words" });
  assert.match(r.content, /expired/);
  assert.equal(r.files[0].attachment.toString(), "T\n\nmy words");
  failWith = null;
  assert.match((await submit("edit", { title: "T", body: "x" })).content, /open too long/);
  login = "someone-else";
  assert.match((await submit("notice", { body: "x" })).content, /belongs to someone-else/);
});

test("without a token it explains what's missing", async () => {
  delete process.env.SITE_GITHUB_TOKEN;
  assert.match((await click("main:site")).content, /isn't connected/);
  process.env.SITE_GITHUB_TOKEN = "test";
});

test("a post's look and date are their own boxes, and nothing hidden shows in the text", async () => {
  issues = [{ number: 1, state: "open", title: "Birthday", body: "<!-- date: 2026-12-16 -->\r\n<!-- look: candle -->", user: { login } }];
  await click("site:edit");
  assert.deepEqual(values(await choose("edit", 1)), ["Birthday", "", "none", "candle", "2026-12-16"]);
  await submit("edit", { title: "Birthday", body: "hi", look: "candle", color: "red", date: "1/2/27" });
  assert.equal(issues[0].body, "<!-- color: red -->\n<!-- date: 2027-01-02 -->\n<!-- look: candle -->\nhi");
  await click("site:edit"); await choose("edit", 1);
  assert.match((await submit("edit", { title: "Birthday", body: "hi", date: "2/30/27" })).content, /isn't a date/);
  assert.match(issues[0].body, /2027-01-02/, "a bad date changes nothing");
});

test("editing a notice keeps settings its form doesn't have", async () => {
  issues = [{ number: 1, state: "open", title: "Notice", body: "<!-- color: red -->\n<!-- date: 2026-12-01 -->\nold", user: { login } }];
  await click("site:edit"); await choose("edit", 1);
  await submit("edit-notice", { body: "new", color: "blue" });
  assert.equal(issues[0].body, "<!-- color: blue -->\n<!-- date: 2026-12-01 -->\nnew");
});

test("projects have a status and due date, their own menu, and can be just a title", async () => {
  assert.match((await submit("project", { title: "Babel", body: "", status: "planned", due: "12/31/26" })).content, /#project-1>/);
  assert.deepEqual([issues[0].title, issues[0].body], ["Project: Babel", "<!-- status: planned -->\n<!-- due: 2026-12-31 -->\n"]);
  const menu = (await click("site:edit")).components[0].components[0];
  assert.deepEqual([menu.custom_id, menu.options[0].label, menu.options[0].description], ["ab:site:pick:edit-project", "Babel", "Planned · due 2026-12-31"]);
  assert.deepEqual(values(await choose("edit-project", 1)), ["Babel", "", "planned", "2026-12-31"]);
  await submit("edit-project", { title: "Babel", body: "x", status: "done" });
  assert.deepEqual([issues[0].title, issues[0].body], ["Project: Babel", "<!-- status: done -->\nx"]);
});

test("a removed post can be put back", async () => {
  await submit("announce", { title: "Old", body: "x" });
  await click("site:remove");
  const undo = JSON.parse(JSON.stringify(await choose("remove", 1))).components[0].components[0];
  assert.equal(undo.custom_id, "ab:site:restore:1");
  assert.equal(issues[0].state, "closed");
  assert.match((await click("site:restore:1", TRUSTED)).content, /requires/);
  assert.match((await click("site:restore:1")).content, /It's back/);
  assert.equal(issues[0].state, "open");
});

const song = (link, caption = "") => submit("song", { link, caption });

test("SOTD adds a song with its title, artist and caption", async () => {
  assert.equal((await click("site:song")).custom_id, "ab:site:modal:song");
  assert.match((await song("https://music.youtube.com/watch?v=aaaaaaaaaaa&si=x", "WE CANNOT STOP\nPERSIST")).content, /Title aaaaaaaaaaa\*\* by Band/);
  await song("https://youtu.be/-bbbbbbbbbb?is=y");
  assert.equal(issues.length, 1, "one issue holds the year");
  assert.deepEqual((await songs.list()).map((s) => [s.video, s.caption]), [["-bbbbbbbbbb", ""], ["aaaaaaaaaaa", "WE CANNOT STOP\nPERSIST"]]);
});

test("two songs saved at once both survive", async () => {
  await song("https://youtu.be/aaaaaaaaaaa");
  await Promise.all([songs.add("https://youtu.be/bbbbbbbbbbb", "", "x"), songs.add("https://youtu.be/ccccccccccc", "", "y")]);
  assert.equal((await songs.list()).length, 3);
});

test("quick changes survive GitHub's list lagging behind", async () => {
  stale = []; // the list never catches up
  await song("https://youtu.be/aaaaaaaaaaa");
  await song("https://youtu.be/bbbbbbbbbbb");
  assert.equal(issues.length, 1, "no second issue for the same year");
  assert.equal(issues[0].body.match(/^\[/gm).length, 2, "both songs are saved");
});

test("songs are edited and removed from their own list, apart from posts", async () => {
  await submit("announce", { title: "Post", body: "x" });
  await song("https://youtu.be/aaaaaaaaaaa", "old");
  const [{ id }] = await songs.list();
  const menus = (await click("site:edit")).components.slice(0, 2).map((r) => r.components[0].options.map((o) => o.label));
  assert.deepEqual(menus, [["Post"], ["Title aaaaaaaaaaa"]]);
  const form = await choose("edit-song", id);
  const original = { link: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Title aaaaaaaaaaa", artist: "Band" };
  assert.deepEqual(form.components.map((l) => l.component.value), [original.link, original.title, original.artist, "old"]);
  await submit("edit-song", { ...original, link: "https://youtu.be/ddddddddddd", artist: "Me", caption: "new" });
  const [edited] = await songs.list();
  assert.deepEqual([edited.video, edited.title, edited.artist, edited.caption], ["ddddddddddd", "Title ddddddddddd", "Me", "new"]);
  await click("site:remove");
  assert.match((await choose("remove-song", id)).content, /Taken down/);
  assert.equal((await songs.list()).length, 0);
  assert.equal((await site.list()).length, 1);
});

test("a song whose video is gone can still be edited", async () => {
  issues = [{ number: 1, state: "open", title: "Songs 2026", body: '```json\n["2026-11-11","","HEADCOUNT","Wesley May","7",""]\n```', user: { login } }];
  await click("site:edit");
  const form = await choose("edit-song", 7);
  assert.equal(form.components[0].component.required, false);
  await submit("edit-song", { link: "", title: "HEADCOUNT", artist: "Wesley May", caption: "mine" });
  assert.equal((await songs.list())[0].caption, "mine");
});

test("bad links are refused with a reason, and below Council nothing works", async () => {
  assert.match((await song("https://example.com/x")).content, /isn't a YouTube/);
  assert.match((await song("https://youtu.be/gonegonegon")).content, /can't find/);
  assert.match((await submit("song", { link: "https://youtu.be/aaaaaaaaaaa", caption: "" }, TRUSTED)).content, /requires/);
  assert.equal(issues.length, 0);
});

test("song titles are tidied without mistaking an uploader for the artist", () => {
  assert.deepEqual(songs.tidy("Tame Impala - Dracula (Official Video)", "tameimpalaVEVO"), { title: "Dracula", artist: "Tame Impala" });
  assert.deepEqual(songs.tidy("Dead Drop - Wesley May", "Wesley May"), { title: "Dead Drop", artist: "Wesley May" });
  assert.deepEqual(songs.tidy("Heaven Pierce Her - No Devil Lived On", "Hakita"), { title: "Heaven Pierce Her - No Devil Lived On", artist: "Hakita" });
});

test("new posts can also go to Discord, without pinging", async () => {
  const last = (await click("site:notice")).components.at(-1).component;
  assert.deepEqual([last.custom_id, last.required], ["discord", false]);
  await submit("notice", { body: "quiet" });
  assert.equal(sent.length, 0, "nothing is sent unless a channel is picked");
  assert.match((await submit("announce", { title: "Game night", body: "@everyone", color: "red", discord: "5" })).content, /Also posted in <#5>/);
  const embed = sent[0].embeds[0].toJSON();
  assert.deepEqual([sent[0].id, sent[0].allowedMentions, embed.title, embed.description, embed.color], ["5", { parse: [] }, "Game night", "@everyone", 0xe74c3c]);
  await submit("song", { link: "https://youtu.be/aaaaaaaaaaa", caption: "hi", discord: "6" });
  assert.equal(sent[1].content, "**Song of the Day**\nhi\nhttps://www.youtube.com/watch?v=aaaaaaaaaaa");
});

test("a Discord problem is reported but the website post stays; a website problem sends nothing", async () => {
  sendFails = true;
  assert.match((await submit("notice", { body: "x", discord: "5" })).content, /^Done[^]*didn't post in <#5>/);
  assert.equal(issues.length, 1);
  sendFails = false; failWith = 500;
  assert.match((await submit("notice", { body: "x", discord: "5" })).content, /didn't go through/);
  assert.equal(sent.length, 0);
});

test("lore has its own menu and stays lore when edited", async () => {
  await submit("announce", { title: "Post", body: "x" });
  assert.match((await submit("lore", { title: "The Fold", body: "old" })).content, /#lore-2>/);
  assert.equal(issues[0].title, "Lore: The Fold");
  const menus = (await click("site:edit")).components.map((r) => r.components[0]).filter((c) => c.options);
  assert.deepEqual(menus.map((m) => [m.custom_id, m.options.map((o) => o.label)]),
    [["ab:site:pick:edit", ["Post"]], ["ab:site:pick:edit-lore", ["The Fold"]]]);
  assert.deepEqual(values(await choose("edit-lore", 2)), ["The Fold", "old"]);
  await submit("edit-lore", { title: "The Fold II", body: "new" });
  assert.deepEqual([issues[0].title, issues[0].body], ["Lore: The Fold II", "new"]);
  await click("site:remove");
  assert.match((await choose("remove-lore", 2)).content, /Taken down/);
  assert.equal(issues[0].state, "closed");
});

// ---------- the active order ----------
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
  assert.match((await click("main:site")).content, new RegExp(`Order #${order.id} is scrolling`));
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
  assert.match((await click("main:site")).content, /out of date/);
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

// ---------- fronts ----------
const front = (n, faction, body = `<!-- front: ${faction.toLowerCase()} -->\nx`) => ({ number: n, state: "open", title: `Front: ${faction}`, body, user: { login } });

test("a front setting is read and written like the others", () => {
  const text = site.writeBody("hi", { order: "4", front: "illuminate" });
  assert.equal(text, "<!-- order: 4 -->\n<!-- front: illuminate -->\nhi");
  assert.deepEqual(site.readBody(text), { settings: { order: "4", front: "illuminate" }, body: "hi" });
});

test("Front posts aren't offered under Edit or Remove, and the newest one is the front", async () => {
  issues = [front(3, "Automatons"), front(2, "Terminids", "no line, so the title says"), { number: 1, state: "open", title: "Frontline report", body: "x", user: { login } }];
  assert.deepEqual((await site.list()).map((p) => p.title), ["Frontline report"]);
  assert.equal(await site.getFront(), "automatons");
  issues.shift();
  assert.equal(await site.getFront(), "terminids");
  issues.shift();
  assert.equal(await site.getFront(), null);
});

test("setFront keeps one Front post open, and null closes them all", async () => {
  issues = [front(2, "Terminids"), front(1, "Illuminate")];
  await site.setFront("automatons");
  assert.deepEqual(open().map((i) => [i.number, i.title, i.body]),
    [[2, "Front: Automatons", "<!-- front: automatons -->\nFaction colours for the board. Close this issue to go back to normal."]]);
  await site.setFront("illuminate");
  assert.deepEqual(open().map((i) => [i.number, i.title]), [[2, "Front: Illuminate"]], "the open one is reused");
  await site.setFront(null);
  assert.equal(open().length, 0);
  await site.setFront("terminids");
  assert.deepEqual(open().map((i) => i.title), ["Front: Terminids"], "with none open, one is made");
  await assert.rejects(site.setFront("bugs"), /isn't a front/);
});

test("/a Site's Front button marks the current faction and changes it", async () => {
  issues = [front(1, "Terminids")];
  assert.match((await click("main:site")).content, /Terminids colours/);
  const menu = (await click("site:front")).components[0].components[0];
  assert.deepEqual([menu.custom_id, menu.options.map((o) => o.value), menu.options.find((o) => o.default).value],
    ["ab:site:pick:front", ["terminids", "automatons", "illuminate", "none"], "terminids"]);
  assert.match((await choose("front", "automatons")).content, /now in Automatons colours/);
  assert.deepEqual(open().map((i) => i.title), ["Front: Automatons"]);
  assert.match((await choose("front", "none")).content, /Stood down/);
  assert.equal(open().length, 0);
  failWith = 401;
  assert.match((await choose("front", "illuminate")).content, /Couldn't change the front\. .*expired/);
  failWith = null;
  assert.match((await choose("front", "illuminate", TRUSTED)).content, /requires/);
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
