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
const submit = (id, fields, roles) => step("modal", `ab:site:modal:${id}`, { fields: { getTextInputValue: (k) => fields[k], getStringSelectValues: () => [fields.color ?? "none"], getSelectedChannels: () => (fields.discord ? { first: () => ({ id: fields.discord }) } : null) } }, roles);
const values = (form) => form.components.map((l) => l.component.value ?? l.component.options.find((o) => o.default).value);

test("Site opens from /a with its actions and a way back", async () => {
  const screen = await click("main:site");
  assert.deepEqual(screen.components.flatMap((r) => r.components.map((c) => c.custom_id)),
    ["ab:site:notice", "ab:site:announce", "ab:site:song", "ab:site:lore", "ab:site:edit", "ab:site:remove", "ab:main:back"]);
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
  assert.deepEqual(values(await choose("edit", 1)), ["Game night", "Ask @someone", "none"]);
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
