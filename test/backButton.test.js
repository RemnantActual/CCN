const test = require("node:test");
const assert = require("node:assert/strict");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require("discord.js");
const { addBack } = require("../src/lib/hubs/backButton");

const P = "mn:main:";
const buttons = (...ids) => new ActionRowBuilder().addComponents(ids.map((id) => new ButtonBuilder().setCustomId(id).setLabel(id).setStyle(ButtonStyle.Primary)));
const select = (id) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).addOptions({ label: "a", value: "a" }));
const ids = (payload) => payload.components.map((r) => (r.toJSON ? r.toJSON() : r).components.map((c) => c.custom_id));

test("appends a Back to menu row to a menu screen", () => {
  const out = addBack({ content: "x", components: [select("mn:a")] }, P);
  assert.deepEqual(ids(out), [["mn:a"], ["mn:main:back"]]);
});

test("leaves result screens (no components) alone", () => {
  const payload = { content: "done", components: [] };
  assert.equal(addBack(payload, P), payload);
  assert.equal(addBack("text", P), "text");
});

test("doesn't add Back to the main menu or a screen that already has it", () => {
  const main = { components: [buttons("mn:main:dice", "mn:main:tarot")] };
  assert.equal(addBack(main, P), main);
  const once = addBack({ components: [select("mn:a")] }, P);
  assert.deepEqual(ids(addBack(once, P)), ids(once));
});

test("five rows: squeezes into a last button row with room, otherwise skips", () => {
  const full = [select("a"), select("b"), select("c"), select("d")];
  assert.deepEqual(ids(addBack({ components: [...full, buttons("go")] }, P)).at(-1), ["go", "mn:main:back"]);
  const noRoom = { components: [...full, select("e")] };
  assert.equal(addBack(noRoom, P), noRoom);
});
