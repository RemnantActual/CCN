// Runs against a throwaway in-memory database, never data/ccn.sqlite.
process.env.DB_PATH = ":memory:";
process.env.GUILD_ID = "guild";

const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../src/db/db");
const config = require("../src/config");
const { runBirthdaySweep, isBirthday, localNow } = require("../src/lib/birthdays");

let sent, failing, here;
const client = {
  guilds: { cache: new Map([["guild", { members: { fetch: async (id) => { if (!here.includes(id)) throw new Error("Unknown Member"); return { toString: () => `<@${id}>` }; } } }]]) },
  channels: { fetch: async (id) => ({ send: async (m) => { if (failing) throw new Error("down"); sent.push({ id, ...m }); } }) }
};
const file = (id, dob, status = "submitted", at = "2026-01-01 00:00:00") =>
  db.prepare("INSERT INTO intake_responses (discord_id, status, dob, submitted_at) VALUES (?, ?, ?, ?)").run(id, status, dob, at);
const sweep = (iso) => runBirthdaySweep(client, new Date(iso));

beforeEach(() => {
  sent = []; failing = false; here = ["1", "2", "3"];
  db.exec("DELETE FROM intake_responses; DELETE FROM birthday_pings");
});

test("pings Trusted Few and Council once in the alerts channel, with no age or year", async () => {
  file("1", "04/25/1995");
  file("2", "4/26/1995");
  await sweep("2027-04-25T12:59:00Z"); // 8:59 AM Eastern
  assert.equal(sent.length, 0);
  await sweep("2027-04-25T13:00:00Z");
  await sweep("2027-04-25T14:00:00Z");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, config.channels.adminAlerts);
  assert.match(sent[0].content, /It's <@1>'s birthday today!/);
  assert.equal(sent[0].content.replace(/<[^>]*>/g, "").match(/\d/), null, "no numbers outside the mentions");
  assert.deepEqual(sent[0].allowedMentions, { roles: [config.roles.trustedFew, config.roles.council] });
  await sweep("2028-04-25T13:00:00Z");
  assert.equal(sent.length, 2, "and again next year");
});

test("goes by the Eastern day, not UTC's", async () => {
  file("1", "04/25/1995");
  await sweep("2027-04-26T02:00:00Z"); // still the 25th, 10 PM
  assert.equal(sent.length, 1);
  db.exec("DELETE FROM birthday_pings");
  await sweep("2027-04-25T02:00:00Z"); // the 24th
  assert.equal(sent.length, 1);
  assert.equal(localNow(new Date("2027-01-01T05:00:00Z")).hour, 0);
});

test("a failed post is tried again, and several birthdays all go out", async () => {
  file("1", "04/25/1995"); file("2", "1990-04-25");
  failing = true;
  await assert.rejects(sweep("2027-04-25T13:00:00Z"));
  failing = false;
  await sweep("2027-04-25T14:00:00Z");
  assert.equal(sent.length, 2);
});

test("skips drafts, people who left, blank dates, and uses the latest intake", async () => {
  file("1", "04/25/1995", "draft");
  file("9", "04/25/1995");
  file("2", null);
  file("3", "04/25/1995"); file("3", "05/01/1995", "submitted", "2026-02-01 00:00:00");
  await sweep("2027-04-25T13:00:00Z");
  assert.equal(sent.length, 0);
});

test("February 29 is the 28th in other years", () => {
  assert.ok(isBirthday("02/29/2004", { year: 2027, month: 2, day: 28 }));
  assert.ok(!isBirthday("02/29/2004", { year: 2028, month: 2, day: 28 }));
  assert.ok(isBirthday("02/29/2004", { year: 2028, month: 2, day: 29 }));
});
