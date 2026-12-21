const test = require("node:test");
const assert = require("node:assert/strict");
const { mainMenuComponents, MAIN_PREFIX } = require("../src/commands/admin-button");

const keys = (rows) => rows.flatMap((r) => r.toJSON().components.map((c) => c.custom_id.slice(MAIN_PREFIX.length)));

test("outside Remnant Division, Council sees only the portable actions", () => {
  assert.deepEqual(keys(mainMenuComponents(true, "c", false)).sort(), [
    "announce", "echo", "encryption", "osint-username", "purge-channel", "purge-dms", "warn"
  ]);
});

test("in Remnant Division, Council sees every action", () => {
  const all = keys(mainMenuComponents(true, "c", true));
  assert.ok(all.includes("rank") && all.includes("quests") && all.includes("purge-channel"));
  assert.equal(all.length, 18); // Site moved to Core Systems (/site)
});
