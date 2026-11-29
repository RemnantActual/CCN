// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "111";

const test = require("node:test");
const assert = require("node:assert/strict");
const cyberware = require("../src/lib/cyberware");
const config = require("../src/config");
const tokens = require("../src/lib/tokens");
const tokenPanel = require("../src/lib/hubs/menu/tokens");
const adminHub = require("../src/lib/hubs/admin/cyberware");

const item = (id) => cyberware.getItem(id);
let n = 0;
const member = () => `member-${++n}`;

test("every catalog piece has a real slot and a usable id", () => {
  assert.ok(cyberware.CATALOG.length > 0);
  for (const piece of cyberware.CATALOG) {
    assert.ok(cyberware.slotInfo(piece.slot), piece.id);
    assert.ok(!piece.id.includes(":"), piece.id);
  }
  assert.equal(new Set(cyberware.CATALOG.map((p) => p.id)).size, cyberware.CATALOG.length);
});

test("one piece per slot", () => {
  const id = member();
  assert.deepEqual(cyberware.install(id, item("oracle")), { ok: true });
  assert.deepEqual(cyberware.install(id, item("sentry")), { ok: false, reason: "slot" });
  assert.equal(cyberware.getInstalled(id).length, 1);
});

test("install cap holds, and removing a piece frees a space", () => {
  const id = member();
  for (const piece of ["oracle", "mantis", "dynalar"]) assert.equal(cyberware.install(id, item(piece)).ok, true);
  assert.deepEqual(cyberware.install(id, item("paraline")), { ok: false, reason: "cap" });
  assert.equal(cyberware.remove(id, "arms"), true);
  assert.equal(cyberware.remove(id, "arms"), false);
  assert.equal(cyberware.install(id, item("paraline")).ok, true);
});

test("the cap scales with tier: base 3, Cognizants 4, Trusted Few and Council 5", () => {
  const withRole = (roleId) => ({ roles: [roleId] });
  assert.equal(cyberware.maxInstallsFor(null), 3);
  assert.equal(cyberware.maxInstallsFor(withRole(config.roles.randoms)), 3);
  assert.equal(cyberware.maxInstallsFor(withRole(config.roles.cognizants)), 4);
  assert.equal(cyberware.maxInstallsFor(withRole(config.roles.trustedFew)), 5);
  assert.equal(cyberware.maxInstallsFor(withRole(config.roles.council)), 5);

  const id = member();
  for (const piece of ["oracle", "mantis", "dynalar", "paraline"]) assert.equal(cyberware.install(id, item(piece), 4).ok, true);
  const fifth = cyberware.CATALOG.find((p) => !cyberware.getInstalled(id).some((row) => row.slot === p.slot));
  assert.deepEqual(cyberware.install(id, fifth, 4), { ok: false, reason: "cap" });
  assert.equal(cyberware.install(id, fifth, 5).ok, true);
});

test("every catalog piece has exactly one working reward", () => {
  for (const piece of cyberware.CATALOG) {
    const matches = config.rewards.filter((r) => r.grants?.cyberware === piece.id);
    assert.equal(matches.length, 1, piece.id);
    for (const token of Object.keys(matches[0].cost)) assert.ok(tokens.TOKENS.some((t) => t.key === token), token);
    assert.ok(!matches[0].id.includes(":"));
  }
});

function fakeRedeem(userId, rewardId) {
  const calls = { updates: [], edits: [], notes: [] };
  return {
    calls,
    client: { channels: { fetch: async () => ({ send: async (p) => calls.notes.push(p) }) } },
    customId: `tok:redeem:${userId}:${rewardId}`,
    user: { id: userId, username: "wes" },
    update: async (p) => calls.updates.push(p),
    editReply: async (p) => calls.edits.push(p),
    inGuild: () => true
  };
}
const grantMeta = { reason: "admin_grant", actorId: "admin" };

test("buying a reward spends the tokens, installs the piece and notes it for admins", async () => {
  const id = member();
  tokens.grant(id, "yellow", 1, grantMeta);
  const interaction = fakeRedeem(id, "cyber-bionic-joints");
  await tokenPanel.handleButton(interaction);
  assert.equal(tokens.getBalance(id, "yellow"), 0);
  assert.equal(cyberware.getInstalled(id)[0].item_name, "Bionic Joints");
  assert.equal(interaction.calls.notes.length, 1);
  assert.match(interaction.calls.notes[0].content, /Bionic Joints/);
  assert.deepEqual(interaction.calls.notes[0].allowedMentions, { parse: [] });
});

test("a full slot or the limit refuses before any tokens are spent", async () => {
  const slotTaken = member();
  cyberware.install(slotTaken, item("bionic-joints"));
  tokens.grant(slotTaken, "yellow", 1, grantMeta);
  await tokenPanel.handleButton(fakeRedeem(slotTaken, "cyber-bionic-joints"));
  assert.equal(tokens.getBalance(slotTaken, "yellow"), 1);

  const capped = member();
  for (const piece of ["oracle", "mantis", "dynalar"]) cyberware.install(capped, item(piece));
  tokens.grant(capped, "yellow", 1, grantMeta);
  await tokenPanel.handleButton(fakeRedeem(capped, "cyber-bionic-joints"));
  assert.equal(tokens.getBalance(capped, "yellow"), 1);
  assert.equal(cyberware.getInstalled(capped).length, 3);
});

function fakeAdmin(customId, values, roleId) {
  const calls = { updates: [], replies: [] };
  return {
    calls,
    customId,
    values,
    member: { roles: { cache: { has: (id) => id === roleId } } },
    update: async (p) => calls.updates.push(p),
    deferUpdate: async () => {},
    editReply: async (p) => calls.updates.push(p),
    reply: async (p) => calls.replies.push(p)
  };
}

test("an admin can apply chrome for free, within the limits", async () => {
  const id = member();
  const applied = fakeAdmin(`ab:cyb:apply:${id}`, ["oracle"], config.roles.trustedFew);
  assert.ok(adminHub.isApplySelect(applied.customId));
  await adminHub.handleApplySelect(applied);
  assert.equal(cyberware.getInstalled(id)[0].item_name, item("oracle").name);
  assert.match(applied.calls.updates[0].content, /Applied/);

  const repeat = fakeAdmin(`ab:cyb:apply:${id}`, ["sentry"], config.roles.trustedFew);
  await adminHub.handleApplySelect(repeat);
  assert.equal(cyberware.getInstalled(id).length, 1);
  assert.match(repeat.calls.updates[0].content, /already has chrome/);
});

test("non-admins can't apply chrome", async () => {
  const id = member();
  const denied = fakeAdmin(`ab:cyb:apply:${id}`, ["oracle"], "not-a-tier-role");
  await adminHub.handleApplySelect(denied);
  assert.equal(cyberware.getInstalled(id).length, 0);
  assert.equal(denied.calls.replies.length, 1);
});

test("old install-post columns are dropped from an existing table", () => {
  const Database = require("better-sqlite3");
  const old = new Database(":memory:");
  old.exec("CREATE TABLE t (discord_id TEXT, slot TEXT, item_name TEXT, downside TEXT NOT NULL, post_url TEXT NOT NULL, PRIMARY KEY (discord_id, slot))");
  old.exec("INSERT INTO t VALUES ('a', 'ocular', 'Oracle', 'x', 'y')");
  for (const col of ["downside", "post_url"]) old.exec(`ALTER TABLE t DROP COLUMN ${col}`);
  old.exec("INSERT INTO t (discord_id, slot, item_name) VALUES ('b', 'arms', 'Blades')");
  assert.equal(old.prepare("SELECT COUNT(*) AS n FROM t").get().n, 2);
});

test("every slot fits a select menu, and only simple chrome skips Full Spectrum", () => {
  for (const slot of cyberware.SLOTS) assert.ok(cyberware.CATALOG.filter((p) => p.slot === slot.key).length <= 25, slot.key);
  const cheap = config.rewards.filter((r) => !r.cost.spectrum).map((r) => r.name).sort();
  assert.deepEqual(cheap, ["Basic Kiroshi Optics", "Bionic Joints", "Handle Wrap", "Subdermal Armor", "Titanium Bones"]);
});

function fakePage(userId, page) {
  const calls = { updates: [] };
  return { calls, customId: `tok:rewards:${userId}:${page}`, user: { id: userId, username: "wes" }, update: async (p) => calls.updates.push(p) };
}
const buttonIds = (payload) => payload.components.flatMap((row) => row.toJSON().components.map((c) => c.custom_id));

test("every reward can be reached across the pages, within Discord's limits", async () => {
  const id = member();
  const seen = new Set();
  const pages = Math.ceil(config.rewards.length / 15);
  for (let page = 0; page < pages; page++) {
    const interaction = fakePage(id, page);
    await tokenPanel.handleButton(interaction);
    const payload = interaction.calls.updates[0];
    assert.ok(payload.components.length <= 4, "room left for Back to menu");
    assert.ok(payload.embeds[0].toJSON().description.length <= 4096);
    const ids = buttonIds(payload);
    assert.equal(new Set(ids).size, ids.length);
    for (const b of ids) if (b.startsWith("tok:preview:")) seen.add(b.split(":")[3]);
  }
  assert.equal(seen.size, config.rewards.length);
});

test("a redeem from a later page stays on that page", async () => {
  const id = member();
  tokens.grant(id, "cyan", 1, grantMeta);
  const interaction = fakeRedeem(id, "cyber-subdermal");
  await tokenPanel.handleButton(interaction);
  assert.equal(cyberware.getInstalled(id)[0].item_name, "Subdermal Armor");
  const expected = Math.floor(config.rewards.findIndex((r) => r.id === "cyber-subdermal") / 15) + 1;
  assert.match(interaction.calls.edits.at(-1).embeds[0].toJSON().footer.text, new RegExp(`^Page ${expected} of`));
});

test("an admin picks a slot first, then that slot's pieces", async () => {
  const id = member();
  const pick = fakeAdmin(`ab:cyb:slot:${id}`, ["nervous"], config.roles.trustedFew);
  assert.ok(adminHub.isApplySelect(pick.customId));
  await adminHub.handleApplySelect(pick);
  const rows = pick.calls.updates[0].components.map((r) => r.toJSON());
  const pieces = rows.flatMap((r) => r.components).find((c) => c.custom_id === `ab:cyb:apply:${id}`);
  assert.equal(pieces.options.length, cyberware.CATALOG.filter((p) => p.slot === "nervous").length);
  assert.ok(rows.length <= 4, "room left for Back to menu");
});

test("every piece describes itself, and buyers and owners both see it", async () => {
  for (const piece of cyberware.CATALOG) assert.ok(piece.description && piece.description.length <= 100, piece.id);
  const id = member();
  const interaction = fakePage(id, 0);
  await tokenPanel.handleButton(interaction);
  assert.ok(interaction.calls.updates[0].embeds[0].toJSON().description.includes(item("basic-kiroshi").description));
  assert.ok(cyberware.formatInstall({ slot: "ocular", item_name: item("oracle").name }).includes(item("oracle").description));
  assert.ok(!cyberware.formatInstall({ slot: "ocular", item_name: "Retired piece" }).includes("↳"));
});

function fakePress(userId, customId, presser = userId) {
  const calls = { updates: [], replies: [] };
  return { calls, customId, user: { id: presser, username: "wes" }, update: async (p) => calls.updates.push(p), reply: async (p) => calls.replies.push(p) };
}
const previewOf = (id, rewardId) => fakePress(id, `tok:preview:${id}:${rewardId}`);
const buttons = (payload) => payload.components.flatMap((row) => row.toJSON().components);

test("a preview shows the piece and spends nothing, even before Buy is pressed", async () => {
  const id = member();
  tokens.grant(id, "yellow", 1, grantMeta);
  const interaction = previewOf(id, "cyber-bionic-joints");
  await tokenPanel.handleButton(interaction);
  const payload = interaction.calls.updates[0];
  const embed = payload.embeds[0].toJSON();
  assert.equal(embed.title, "Bionic Joints");
  assert.ok(embed.description.includes(item("bionic-joints").description));
  assert.ok(embed.description.includes("Skeleton"));
  const [buy, cancel] = buttons(payload);
  assert.equal(buy.label, "Buy");
  assert.equal(buy.custom_id, `tok:redeem:${id}:cyber-bionic-joints`);
  assert.ok(!buy.disabled);
  assert.equal(cancel.label, "Cancel");
  assert.equal(tokens.getBalance(id, "yellow"), 1);
  assert.equal(cyberware.getInstalled(id).length, 0);
});

test("Buy is disabled, with the reason shown, when it can't go through", async () => {
  const broke = member();
  const poor = previewOf(broke, "cyber-bionic-joints");
  await tokenPanel.handleButton(poor);
  assert.ok(buttons(poor.calls.updates[0])[0].disabled);
  assert.match(poor.calls.updates[0].embeds[0].toJSON().description, /don't have the tokens/);

  const owner = member();
  cyberware.install(owner, item("bionic-joints"));
  tokens.grant(owner, "yellow", 1, grantMeta);
  const taken = previewOf(owner, "cyber-bionic-joints");
  await tokenPanel.handleButton(taken);
  assert.ok(buttons(taken.calls.updates[0])[0].disabled);
  assert.match(taken.calls.updates[0].embeds[0].toJSON().description, /already has chrome/);
});

test("Cancel returns to the piece's page without spending", async () => {
  const id = member();
  tokens.grant(id, "cyan", 1, grantMeta);
  const preview = previewOf(id, "cyber-subdermal");
  await tokenPanel.handleButton(preview);
  const cancel = fakePress(id, buttons(preview.calls.updates[0])[1].custom_id);
  await tokenPanel.handleButton(cancel);
  const expected = Math.floor(config.rewards.findIndex((r) => r.id === "cyber-subdermal") / 15) + 1;
  assert.match(cancel.calls.updates[0].embeds[0].toJSON().footer.text, new RegExp(`^Page ${expected} of`));
  assert.equal(tokens.getBalance(id, "cyan"), 1);
  assert.equal(cyberware.getInstalled(id).length, 0);
});

test("someone else can't press another member's preview", async () => {
  const id = member();
  const other = fakePress(id, `tok:preview:${id}:cyber-bionic-joints`, member());
  await tokenPanel.handleButton(other);
  assert.equal(other.calls.updates.length, 0);
  assert.equal(other.calls.replies.length, 1);
});
