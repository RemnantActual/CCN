// The war map's way in to CCN, with nothing on this PC open to the internet: a Discord webhook as a
// mailbox. CCN makes a webhook ("War map") in config war.mailChannel, a channel only it needs to read,
// and puts the webhook's address in each sign-in link from /war (lib/warPass.js), never in the page.
//
// The page posts a request to the webhook as a message: { v: 1, op, pass, ... }. CCN sees it at once,
// checks the pass and the member's roles, runs the same code as /war's buttons (sendAs, buyAs), and edits
// the message to hold the answer, { re: 1, status, ok, text } or { re: 1, status, error }. The page reads
// that back through the webhook, and CCN deletes the message a minute later. Requests older than two
// minutes (the bot was down) are answered as too late, not acted on. Anything else posted there is deleted.
//
//   { op: "me", after }                  who you are, whether you can act, the free pool, your cooldown and tokens;
//                                        with after (ms), also the war moves posted since then, if they fit
//                                        (moves: [...]), or more: true when the page should read GitHub instead
//   { op: "send", node, n }              send troops (queued like /war's)
//   { op: "buy", token, amount }         buy troops with tokens
//
// If the webhook's address gets around, delete the webhook in the channel's settings: CCN makes a new one,
// and only links from /war after that carry it. Off while mailChannel is empty.

const config = require("../config");
const war = require("./war");
const warPass = require("./warPass");
const tokens = require("./tokens");
const { hasMinimumTier } = require("./permissions");

const NAME = "War map";
const MIN_TIER = "cognizants";
const MAX_AGE_MS = 2 * 60000; // a request older than this isn't acted on
const KEEP_MS = 60000; // how long an answer stays for the page to read
const MAX_BUY = 100; // tokens in one purchase
const RATE = 30; // requests a minute per member
const MAX_ANSWER = 2000 - 10; // a Discord message, less room for { re: 1 }
const SIGNED_OUT = "Your sign-in has run out. In the Discord, type /war and press Open the map signed in.";

const channelId = () => String(config.war?.mailChannel ?? "").trim();
const isOn = () => /^\d{15,25}$/.test(channelId());

// handle(request) -> { status, ...answer }. getMember(id): the home server member, or null.
function create({ getMember, now = () => Date.now() }) {
  const cmd = require("../commands/war"); // here, not at the top: commands/war needs this file
  const hits = new Map(); // member id -> { start, count }
  const limited = (id) => {
    const t = now(), h = hits.get(id);
    if (!h || t - h.start >= 60000) {
      if (hits.size > 5000) hits.clear();
      hits.set(id, { start: t, count: 1 });
      return false;
    }
    return ++h.count > RATE;
  };

  return async function handle(req) {
    const op = req?.op;
    if (!["me", "send", "buy"].includes(op)) return { status: 400, error: "That wasn't understood." };
    const user = warPass.verify(req.pass, now());
    if (!user) return { status: 401, error: SIGNED_OUT };
    if (limited(user.id)) return { status: 429, error: "Too many tries. Wait a minute." };

    const member = await getMember(user.id);
    const allowed = Boolean(member && hasMinimumTier(member, MIN_TIER));
    const who = { id: user.id, tag: `${user.name || user.id} (map)` };

    if (op === "me") {
      let state = null, problem = null;
      try {
        state = await war.getWar();
      } catch (err) {
        problem = `Couldn't load the war. ${err.message}`;
      }
      const have = tokens.getBalances(user.id);
      const answer = {
        status: 200, name: user.name, expires: user.expires, allowed,
        closed: problem ?? war.closedReason(state),
        pool: state ? war.freePool(state) : 0,
        wait: Math.max(0, cmd.cooldownLeft(user.id)),
        tokens: cmd.prices().map((p) => ({ ...p, have: have[p.key] ?? 0 }))
      };
      if (req.after == null) return answer;
      const moves = state ? await war.movesAfter(Number(req.after), now()).catch(() => null) : null;
      const full = { ...answer, moves };
      return moves && JSON.stringify(full).length <= MAX_ANSWER ? full : { ...answer, more: true };
    }

    if (!allowed) return { status: 403, error: member ? "Sending and buying need Cognizants or above." : "You're not in the Outer Heaven Discord." };

    if (op === "send") {
      const node = war.nodeName(req.node), n = war.troopCount(String(req.n ?? ""));
      if (!node) return { status: 400, error: "That isn't a node." };
      if (!n) return { status: 400, error: `Send a whole number of troops, from 1 to ${war.MAX_SEND}.` };
      const r = await cmd.sendAs(who, node, n);
      return { status: 200, ok: r.ok, text: r.text };
    }

    const amount = Number(req.amount);
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_BUY) return { status: 400, error: `Buy with 1 to ${MAX_BUY} tokens at a time.` };
    const r = await cmd.buyAs(who, String(req.token ?? ""), amount);
    return r.ok
      ? { status: 200, ok: true, text: `Bought ${r.troops} troops for the player pool with ${tokens.formatPlain(r.cost)}. They show on the map within a minute.` }
      : { status: 200, ok: false, text: r.text };
  };
}

// ---------- Discord ----------

let hook = null; // the Webhook
let handle = null;
let problem = null;
const warnOnce = (msg) => {
  if (msg !== problem) console.warn(`War map mailbox: ${msg}`);
  problem = msg;
};

// The webhook, made if it isn't there. Needs Manage Webhooks in mailChannel.
async function ensureHook(client) {
  if (!isOn()) return null;
  if (hook) return hook;
  const channel = await client.channels.fetch(channelId());
  const mine = (await channel.fetchWebhooks()).find((w) => w.owner?.id === client.user.id && w.name === NAME && w.token);
  hook = mine ?? (await channel.createWebhook({ name: NAME, reason: "The war map's mailbox (CCN)" }));
  return hook;
}

// "id/token" for a sign-in link, or null while it's off or the webhook can't be made.
async function hookFor(client) {
  try {
    const h = await ensureHook(client);
    problem = null;
    return h ? `${h.id}/${h.token}` : null;
  } catch (err) {
    warnOnce(`couldn't set up the webhook: ${err.message}`);
    return null;
  }
}

const isMailbox = (message) => Boolean(hook && message.webhookId === hook.id);

async function onMessage(message, now = Date.now()) {
  const h = hook;
  let req = null;
  try {
    req = JSON.parse(message.content);
  } catch {}
  if (!req || typeof req !== "object" || req.v !== 1) return h.deleteMessage(message.id).catch(() => {});
  const answer = now - message.createdTimestamp > MAX_AGE_MS
    ? { status: 408, error: "That reached CCN too late to act on. Try again." }
    : await handle(req).catch((err) => {
      console.error("War map request failed:", err);
      return { status: 500, error: "Something went wrong. Try /war in the Discord." };
    });
  try {
    await h.editMessage(message.id, { content: JSON.stringify({ re: 1, ...answer }).slice(0, 2000), allowedMentions: { parse: [] } });
  } catch (err) {
    if (err.status === 404 || err.code === 10015) hook = null; // the webhook was deleted: a new one next time
    return warnOnce(`couldn't answer: ${err.message}`);
  }
  setTimeout(() => h.deleteMessage(message.id).catch(() => {}), KEEP_MS).unref?.();
}

// On startup: the webhook, and anything left in the channel from before is cleared out.
async function start(client) {
  if (!isOn()) return;
  handle = create({
    getMember: async (id) => {
      const guild = client.guilds.cache.get(process.env.GUILD_ID);
      return guild ? guild.members.fetch(id).catch(() => null) : null;
    }
  });
  if (!(await hookFor(client))) return;
  try {
    const channel = await client.channels.fetch(channelId());
    const left = [...(await channel.messages.fetch({ limit: 100 })).values()].filter((m) => m.webhookId === hook.id);
    for (const m of left) await hook.deleteMessage(m.id).catch(() => {});
    console.log(`War map mailbox: ready in #${channel.name}`);
  } catch (err) {
    warnOnce(`couldn't read the channel: ${err.message}`);
  }
}

module.exports = { NAME, isOn, create, hookFor, isMailbox, onMessage, start };
