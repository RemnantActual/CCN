const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config");
const { getMemberTier, isCouncil, requireTier } = require("../src/lib/permissions");

const OVERRIDE_ID = "537800015335391243";
const guildMember = (id, roleIds = []) => ({ id, user: { id }, roles: { cache: new Set(roleIds) } });
const rawMember = (id, roleIds = []) => ({ user: { id }, roles: roleIds });

test("override user with no roles is Council", () => {
  assert.equal(getMemberTier(guildMember(OVERRIDE_ID)), "council");
  assert.equal(isCouncil(guildMember(OVERRIDE_ID)), true);
});

test("override works on a raw API member", () => {
  assert.equal(getMemberTier(rawMember(OVERRIDE_ID)), "council");
});

test("a lower role does not demote an override", () => {
  assert.equal(getMemberTier(guildMember(OVERRIDE_ID, [config.roles.randoms])), "council");
});

test("other users still resolve from roles only", () => {
  assert.equal(getMemberTier(guildMember("1")), null);
  assert.equal(getMemberTier(rawMember("1", [config.roles.trustedFew])), "trustedFew");
});

test("requireTier passes the override user without replying", async () => {
  let replied = false;
  const interaction = { member: guildMember(OVERRIDE_ID), reply: async () => { replied = true; } };
  assert.equal(await requireTier(interaction, "council"), "council");
  assert.equal(replied, false);
});
