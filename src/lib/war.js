// The Outer Heaven war now runs in Remnant Division Core Systems (its own bot, sharing this database):
// /war, the outbox that posts moves to GitHub, WAR ALERTs and the map's mailbox. CCN only records what
// its members earn for the war, in war_outbox and war_chat, and Core Systems sends it within a minute.
const db = require("../db/db");

const queueStmt = db.prepare("INSERT INTO war_outbox (move) VALUES (?)");
const queue = (move) => queueStmt.run(JSON.stringify(move));
const earnCheckin = () => queue(["earn", { kind: "checkin" }]);
const earnOrder = () => queue(["earn", { kind: "order" }]);

// Chat is counted per UTC hour; Core Systems turns each finished hour into one move.
const hourOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 13);
const chatStmt = db.prepare("INSERT INTO war_chat (hour, count) VALUES (?, 1) ON CONFLICT(hour) DO UPDATE SET count = count + 1");
const countChat = () => chatStmt.run(hourOf());

module.exports = { earnCheckin, earnOrder, countChat, hourOf };
