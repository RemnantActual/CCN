// Order type registry. To add a type: write a module with { key, label,
// target ("message" | "channel" | "none" | "game" | "text"), describe(target),
// and either events.{message|reaction|pollVote|presence|checkin|recruit}
// returning the completing user's id, presentMembers() for time-based types,
// matchingMembers() for sweep-checked types, or claimable for admin-approved
// claims } and list it here. Types with create() can also make their own
// target at Post time (see orders.materializeTarget).
const TYPES = [
  require("./poll"),
  require("./react"),
  require("./reply"),
  require("./image"),
  require("./voice"),
  require("./game"),
  require("./checkin"),
  require("./recruit"),
  require("./manual")
];

module.exports = { TYPES, getType: (key) => TYPES.find((t) => t.key === key) };
