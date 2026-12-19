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
//
// The war now (getWar) is played here, not waited for: the site's own rules (war/front.js, read from
// the repo) replay its saved moves and snapshot plus the War moves comments since, so a send shows the
// moment it's posted. If that can't be done, front-war.json from the last Action run is used instead.

const vm = require("vm");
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
const getIssue = async () => (await readSite("front-moves.json"))?.issue ?? null;

// ---------- the war, replayed live ----------

const API = `https://api.github.com/repos/${REPO}/`;
const AUTHOR = "RemnantActual"; // the rules only count this account's comments
const RULES_MS = 10 * 60000; // how long the site's rules are kept before reading them again
const LIVE_MS = 15000; // how long a replayed war is reused
const OVERLAP_MS = 15 * 60000; // comments this long before the saved moves are read again, so none fall between
const NOT_MOVES = ["lock", "unlock"]; // admin passwords share the issue; they aren't war moves

async function github(path, accept = "application/vnd.github+json") {
  const res = await fetch(API + path, {
    headers: { Authorization: `Bearer ${token()}`, Accept: accept, "User-Agent": "CCN" },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split("?")[0]}.`);
  return res;
}

let rules = null; // { W, at }
async function loadRules(now) {
  if (rules && now - rules.at < RULES_MS) return rules.W;
  const src = await (await github("contents/war/front.js?ref=main", "application/vnd.github.raw")).text();
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(src, sandbox, { timeout: 5000 });
  const W = sandbox.module.exports;
  if (typeof W?.replay !== "function" || typeof W?.view !== "function") throw new Error("The site's war rules didn't load.");
  rules = { W, at: now };
  return W;
}

// War moves in comments by AUTHOR made after cut (ms): [type, created_at, data], the way the Action reads them.
function movesFrom(comments, cut) {
  return comments
    .filter((c) => c.user?.login === AUTHOR && Date.parse(c.created_at) > cut)
    .flatMap((c) => String(c.body ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("[")).map((l) => {
      try {
        const [type, data] = JSON.parse(l);
        return typeof type === "string" && !NOT_MOVES.includes(type) ? [type, c.created_at, data ?? {}] : null;
      } catch {
        return null;
      }
    }))
    .filter(Boolean);
}

async function commentsSince(issue, cut) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await (await github(`issues/${issue}/comments?since=${new Date(cut).toISOString()}&per_page=100&page=${page}`)).json();
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

let live = null; // { at, state, cut, recent }: recent is the moves read from comments after cut
let replayProblem = null;
async function replayWar(now) {
  const saved = await readSite("front-moves.json");
  if (!saved?.issue || !Array.isArray(saved.moves) || !saved.at) return undefined; // nothing to replay from
  const [snap, W] = await Promise.all([readSite("front-snap.json").catch(() => null), loadRules(now)]);
  const cut = Date.parse(saved.at) - OVERLAP_MS;
  const recent = movesFrom(await commentsSince(saved.issue, cut), cut);
  const moves = [...saved.moves.filter((m) => Date.parse(m?.[1]) <= cut), ...recent];
  const s = W.resume ? W.resume(snap, moves, now) : W.replay(moves, now);
  return { state: s ? JSON.parse(JSON.stringify(W.view(s))) : null, cut, recent };
}

async function getWar(now = Date.now()) {
  if (!isConnected()) return readSite("front-war.json");
  if (live && now >= live.at && now - live.at < LIVE_MS) return live.state;
  try {
    const got = await replayWar(now);
    if (got === undefined) return readSite("front-war.json");
    live = { at: now, ...got };
    replayProblem = null;
    return got.state;
  } catch (err) {
    if (err.message !== replayProblem) console.warn(`Couldn't replay the war, using the site's copy: ${err.message}`);
    replayProblem = err.message;
    return readSite("front-war.json");
  }
}
const forgetLive = () => { live = null; rules = null; replayProblem = null; };
// For the map (lib/warMailbox.js): the moves posted after the time after (ms), from the live replay, so a
// signed-in page needn't wait on GitHub. null when they can't be told: no live replay, or after is from
// before the comments it read.
async function movesAfter(after, now = Date.now()) {
  await getWar(now);
  if (!live || !Number.isFinite(after) || after < live.cut) return null;
  return live.recent.filter((m) => Date.parse(m[1]) > after);
}

// Why players can't act right now, or null when they can.
function closedReason(war) {
  if (!war || war.war !== "on") return "No war right now.";
  if (war.paused) return "The war is paused.";
  return null;
}

// Where players can send right now, most urgent first: major order targets, then our nodes under
// attack (lowest health first), then our hurt ones, then enemy nodes (cheapest to take first).
// The site marks each node with send and need; a front-war.json from before it did gives [].
// A front's side: "enemy", "friend" (an ally: players send to its nodes to help hold them) or "neutral".
const sideOf = (state, id) => state?.fronts?.find((f) => f.id === id)?.side ?? "enemy";
const isAlly = (state, n) => Boolean(n && n.own !== "us" && sideOf(state, n.own) === "friend");
function targets(state, max = 25) {
  const open = new Set((state?.orders ?? []).filter((o) => o.state === "open").map((o) => o.node));
  const rank = (n) => (open.has(n.name) ? 0 : n.own === "us" ? (n.them > 0 ? 1 : 2) : isAlly(state, n) ? (n.atk > 0 ? 1 : 2) : 3);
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
  if (res.ok) {
    live = null; // so the next look includes it
    return true;
  }
  if (res.status === 401) throw new Error("GitHub rejected the war token. It may have expired.");
  if (res.status === 403 || res.status === 404) throw new Error("The war token can't comment on the MessageBoard repo.");
  throw new Error(`GitHub answered ${res.status}.`);
}

// ---------- earnings ----------

const queueStmt = db.prepare("INSERT INTO war_outbox (move) VALUES (?)");
const queue = (move) => queueStmt.run(JSON.stringify(move));
const earnCheckin = () => queue(["earn", { kind: "checkin" }]);
const earnOrder = () => queue(["earn", { kind: "order" }]);

// A player's send. It goes out a few seconds later (with whatever else is waiting), not at the next minute,
// so it reaches the map quickly; sends that come in together still go as one comment.
let soonMs = 3000, soonTimer = null;
const postSoonAfter = (ms) => { soonMs = ms; }; // null: only the minute tick posts (tests)
function queueSend(node, n, by) {
  queue(["send", { node, n, by }]);
  if (soonMs == null || soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; tick(); }, soonMs);
  soonTimer.unref?.();
}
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

module.exports = { MAP_URL, MAX_SEND, mapUrl, nodeName, troopCount, sideOf, isAlly, targets, isConnected, getWar, getIssue, forgetLive, movesFrom, movesAfter, postSoonAfter, closedReason, postMoves, earnCheckin, earnOrder, queueSend, queuedSends, freePool, countChat, rollChat, tick, hourOf };
