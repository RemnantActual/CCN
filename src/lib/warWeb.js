// The war map's way in to CCN: a small web endpoint so a member signed in on the map (lib/warPass.js)
// can send and buy troops from the page. It runs the same code as /war's buttons (sendAs, buyAs), with
// the same checks: Cognizants+ by their roles right now, the 30-second cooldown, the free pool.
//
// It listens on 127.0.0.1 only (config war.webPort) and is reached from outside through a tunnel at
// config war.webUrl, such as Tailscale Funnel. Off while webUrl is empty. Only the map's own page may
// call it from a browser.
//
//   GET  /me                         who you are, whether you can act, the free pool, your cooldown and tokens
//   POST /send  { node, n }          send troops (queued like /war's)
//   POST /buy   { token, amount }    buy troops with tokens
// Each with "Authorization: Bearer <pass>". Answers are JSON: { ok, text } or { error }.

const http = require("http");
const config = require("../config");
const war = require("./war");
const warPass = require("./warPass");
const tokens = require("./tokens");
const { hasMinimumTier } = require("./permissions");

const ORIGIN = "https://remnantactual.github.io";
const MIN_TIER = "cognizants";
const MAX_BODY = 2048;
const MAX_BUY = 100; // tokens in one purchase
const RATE = { user: 30, ip: 120 }; // requests a minute
const SIGNED_OUT = "Your sign-in has run out. In the Discord, type /war and press Open the map signed in.";

// handle({ method, path, origin, auth, body, ip }) -> { status, json }. getMember(id): the home server member, or null.
function create({ getMember, now = () => Date.now() }) {
  const cmd = require("../commands/war"); // here, not at the top: commands/war needs lib/war first
  const hits = new Map(); // key -> { start, count }
  const limited = (key, max) => {
    const t = now(), h = hits.get(key);
    if (!h || t - h.start >= 60000) {
      if (hits.size > 5000) hits.clear();
      hits.set(key, { start: t, count: 1 });
      return false;
    }
    return ++h.count > max;
  };

  return async function handle({ method, path, origin, auth, body, ip }) {
    if (origin && origin !== ORIGIN) return { status: 403, json: { error: "Not from the war map." } };
    if (method === "OPTIONS") return { status: 204 };
    const route = `${method} ${String(path).split("?")[0].replace(/\/+$/, "")}`;
    if (!["GET /me", "POST /send", "POST /buy"].includes(route)) return { status: 404, json: { error: "Nothing here." } };
    if (limited(`ip:${ip}`, RATE.ip)) return { status: 429, json: { error: "Too many tries. Wait a minute." } };
    const user = warPass.verify(/^Bearer (.+)$/.exec(auth ?? "")?.[1], now());
    if (!user) return { status: 401, json: { error: SIGNED_OUT } };
    if (limited(`user:${user.id}`, RATE.user)) return { status: 429, json: { error: "Too many tries. Wait a minute." } };

    const member = await getMember(user.id);
    const allowed = Boolean(member && hasMinimumTier(member, MIN_TIER));
    const who = { id: user.id, tag: `${user.name || user.id} (map)` };

    if (route === "GET /me") {
      let state = null, problem = null;
      try {
        state = await war.getWar();
      } catch (err) {
        problem = `Couldn't load the war. ${err.message}`;
      }
      const have = tokens.getBalances(user.id);
      return {
        status: 200,
        json: {
          name: user.name, expires: user.expires, allowed,
          closed: problem ?? war.closedReason(state),
          pool: state ? war.freePool(state) : 0,
          wait: Math.max(0, cmd.cooldownLeft(user.id)),
          tokens: cmd.prices().map((p) => ({ ...p, have: have[p.key] ?? 0 }))
        }
      };
    }

    if (!allowed) return { status: 403, json: { error: member ? "Sending and buying need Cognizants or above." : "You're not in the Outer Heaven Discord." } };
    if (body === undefined) return { status: 400, json: { error: "That wasn't understood." } };

    if (route === "POST /send") {
      const node = war.nodeName(body?.node), n = war.troopCount(String(body?.n ?? ""));
      if (!node) return { status: 400, json: { error: "That isn't a node." } };
      if (!n) return { status: 400, json: { error: `Send a whole number of troops, from 1 to ${war.MAX_SEND}.` } };
      const r = await cmd.sendAs(who, node, n);
      return { status: 200, json: { ok: r.ok, text: r.text } };
    }

    const token = String(body?.token ?? ""), amount = Number(body?.amount);
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_BUY) return { status: 400, json: { error: `Buy with 1 to ${MAX_BUY} tokens at a time.` } };
    const r = await cmd.buyAs(who, token, amount);
    return { status: 200, json: r.ok ? { ok: true, text: `Bought ${r.troops} troops for the player pool with ${tokens.formatPlain(r.cost)}. They show on the map within a minute.` } : { ok: false, text: r.text } };
  };
}

let server = null;
function start(client) {
  if (server || !warPass.isOn()) return null;
  const getMember = async (id) => {
    const guild = client.guilds.cache.get(process.env.GUILD_ID);
    return guild ? guild.members.fetch(id).catch(() => null) : null;
  };
  const handle = create({ getMember });
  server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const send = (status, json) => {
      const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", Vary: "Origin" };
      if (origin === ORIGIN) Object.assign(headers, { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "600" });
      res.writeHead(status, headers);
      res.end(json ? JSON.stringify(json) : undefined);
    };
    let raw = "", tooBig = false;
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY) { tooBig = true; req.destroy(); }
    });
    req.on("end", async () => {
      if (tooBig) return;
      let body;
      try {
        body = raw ? JSON.parse(raw) : req.method === "POST" ? undefined : null;
      } catch {
        body = undefined;
      }
      try {
        const ip = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress;
        const r = await handle({ method: req.method, path: req.url, origin, auth: req.headers.authorization, body, ip });
        send(r.status, r.json);
      } catch (err) {
        console.error("War web failed:", err);
        send(500, { error: "Something went wrong. Try /war in the Discord." });
      }
    });
  });
  const port = Number(config.war?.webPort) || 8787;
  server.on("error", (err) => console.warn(`War web couldn't start: ${err.message}`));
  server.listen(port, "127.0.0.1", () => console.log(`War web: on 127.0.0.1:${port}, reached at ${warPass.apiUrl()}`));
  return server;
}

module.exports = { ORIGIN, create, start };
