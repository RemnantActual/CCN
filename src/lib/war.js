// The Outer Heaven war, played on the message board's War tab (github.com/RemnantActual/MessageBoard).
// Every move is a line of JSON, [type, data], in a comment on that repo's open "War moves" issue,
// written by RemnantActual. A GitHub Action replays them all a few minutes later and saves the war to
// the site: data/front-war.json (the war now) and data/front-moves.json (every move, and "issue", the
// War moves issue's number). The time GitHub got the comment is the move's time, so nothing here can
// backdate one. CCN only ever adds comments there; editing or deleting one would rewrite the war.
//
// Earnings (check-ins, order completions, chat) and players' sends wait in war_outbox and go out
// together once a minute, so a slow or down GitHub never holds up a check-in or a send, and nothing is
// lost to a restart. Sends already waiting come off the pool players see (freePool), so two members
// can't both spend the same troops.

const db = require("../db/db");

const REPO = "RemnantActual/MessageBoard";
const SITE_URL = "https://remnantactual.github.io/MessageBoard/";
const MAP_URL = SITE_URL + "#war";
const mapUrl = (node) => (node ? `${MAP_URL}/${encodeURIComponent(node)}` : MAP_URL);
const NODE = /^\s*(?:([a-g])-(\d{2})|core\s+systems|outer\s+heaven)\s*$/i; // the centre was called Outer Heaven; both still work
const MAX_SEND = 9999;
const CHAT_CAP = 500; // the site counts at most this many messages in one chat move
const BATCH = 200; // move lines per comment, well under GitHub's comment size limit

// A fine-grained token for RemnantActual, MessageBoard only, Issues: read and write. The one
// /a -> Site uses does the job too, so it's the fallback.
const token = () => process.env.WAR_GITHUB_TOKEN || process.env.SITE_GITHUB_TOKEN;
const isConnected = () => Boolean(token());

// "g-01" -> "G-01", "core systems" or "outer heaven" -> "Core Systems"; anything else ("G-1", "H-01") -> null.
function nodeName(text) {
  const m = String(text ?? "").match(NODE);
  if (!m) return null;
  return m[1] ? `${m[1].toUpperCase()}-${m[2]}` : "Core Systems";
}

// A whole number of troops from 1 to MAX_SEND, or null.
function troopCount(text) {
  const t = String(text ?? "").trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= MAX_SEND ? n : null;
}

// A file the Action saved on the site; null when it isn't there (no war has been started).
async function readSite(file) {
  const res = await fetch(`${SITE_URL}data/${file}?t=${Date.now()}`, {
    headers: { "Cache-Control": "no-cache", "User-Agent": "CCN" },
    signal: AbortSignal.timeout(15000)
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The website answered ${res.status}.`);
  return res.json();
}
const getWar = () => readSite("front-war.json");
const getIssue = async () => (await readSite("front-moves.json"))?.issue ?? null;

// Why players can't act right now, or null when they can.
function closedReason(war) {
  if (!war || war.war !== "on") return "No war right now.";
  if (war.paused) return "The war is paused.";
  return null;
}

// Where players can send right now, most urgent first: major order targets, then our nodes under
// attack (lowest health first), then our hurt ones, then enemy nodes (cheapest to take first).
// The site marks each node with send and need; a front-war.json from before it did gives [].
function targets(state, max = 25) {
  const open = new Set((state?.orders ?? []).filter((o) => o.state === "open").map((o) => o.node));
  const rank = (n) => (open.has(n.name) ? 0 : n.own === "us" ? (n.them > 0 ? 1 : 2) : 3);
  return (state?.nodes ?? [])
    .filter((n) => n.send)
    .sort((a, b) => rank(a) - rank(b) || (rank(a) === 3 ? a.need - b.need : a.hp - b.hp) || a.name.localeCompare(b.name))
    .slice(0, max)
    .map((n) => ({ ...n, order: open.has(n.name) }));
}

// Posts moves as one comment. Returns false, posting nothing, when there's no war to post to.
async function postMoves(moves) {
  if (!isConnected()) throw new Error("The war isn't connected. Add `WAR_GITHUB_TOKEN` to the bot's `.env` and restart it.");
  const issue = await getIssue();
  if (!issue) return false;
  const res = await fetch(`https://api.github.com/repos/${REPO}/issues/${issue}/comments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, Accept: "application/vnd.github+json", "User-Agent": "CCN" },
    body: JSON.stringify({ body: moves.map((m) => JSON.stringify(m)).join("\n") }),
    signal: AbortSignal.timeout(15000)
  });
  if (res.ok) return true;
  if (res.status === 401) throw new Error("GitHub rejected the war token. It may have expired.");
  if (res.status === 403 || res.status === 404) throw new Error("The war token can't comment on the MessageBoard repo.");
  throw new Error(`GitHub answered ${res.status}.`);
}

// ---------- earnings ----------

const queueStmt = db.prepare("INSERT INTO war_outbox (move) VALUES (?)");
const queue = (move) => queueStmt.run(JSON.stringify(move));
const earnCheckin = () => queue(["earn", { kind: "checkin" }]);
const earnOrder = () => queue(["earn", { kind: "order" }]);

// A player's send, posted with the next batch of earnings.
const queueSend = (node, n, by) => queue(["send", { node, n, by }]);
// Troops in sends still waiting to go out.
function queuedSends() {
  let sum = 0;
  for (const { move } of db.prepare("SELECT move FROM war_outbox").all()) {
    try {
      const [type, data] = JSON.parse(move);
      if (type === "send") sum += Number(data?.n) || 0;
    } catch {}
  }
  return sum;
}
// The pool less the troops already on their way.
const freePool = (state) => Math.max(0, (state?.troops ?? 0) - queuedSends());

// Chat is counted per UTC hour and sent once the hour is over, as one move.
const hourOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 13);
const chatStmt = db.prepare("INSERT INTO war_chat (hour, count) VALUES (?, 1) ON CONFLICT(hour) DO UPDATE SET count = count + 1");
const countChat = () => chatStmt.run(hourOf());
const rollChat = db.transaction((now = Date.now()) => {
  for (const { hour, count } of db.prepare("SELECT hour, count FROM war_chat WHERE hour < ? ORDER BY hour").all(hourOf(now))) {
    if (count > 0) queue(["earn", { kind: "chat", count: Math.min(count, CHAT_CAP) }]);
    db.prepare("DELETE FROM war_chat WHERE hour = ?").run(hour);
  }
});

let problem = null;
// Sends what's waiting. With no war running (or a paused one) it's dropped instead: the rules
// would refuse it, and refusals would crowd players' own out of the site's short list of them.
async function sendOutbox() {
  rollChat();
  if (!isConnected()) return;
  const rows = db.prepare("SELECT id, move FROM war_outbox ORDER BY id LIMIT ?").all(BATCH);
  if (!rows.length) return;
  const done = () => db.prepare(`DELETE FROM war_outbox WHERE id IN (${rows.map(() => "?").join(",")})`).run(...rows.map((r) => r.id));
  try {
    if (closedReason(await getWar())) return done();
    if (!(await postMoves(rows.map((r) => JSON.parse(r.move))))) return done();
    done();
    problem = null;
  } catch (err) {
    // Left waiting for the next minute; said once, not every minute.
    if (err.message !== problem) console.warn(`War earnings didn't reach GitHub: ${err.message}`);
    problem = err.message;
  }
}
// One at a time, so two ticks can't send the same rows.
let running = Promise.resolve();
const tick = () => (running = running.then(sendOutbox, sendOutbox));

module.exports = { MAP_URL, MAX_SEND, mapUrl, nodeName, troopCount, targets, isConnected, getWar, getIssue, closedReason, postMoves, earnCheckin, earnOrder, queueSend, queuedSends, freePool, countChat, rollChat, tick, hourOf };
