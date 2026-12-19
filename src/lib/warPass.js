// Signing in to the war map from Discord. /war gives a Cognizant+ member a link to the map with a pass
// in it: who they are and when it runs out, signed with a secret only this bot knows (made on first
// use, kept in war_web). The page sends the pass back to CCN's web endpoint (lib/warWeb.js) with each
// send or buy, and CCN checks the signature, then the member's roles, every time.
//
// The pass sits after the # in the link, so it never reaches a web server, and the page takes it out
// of the address bar once it has read it. Off while config war.webUrl (the endpoint's public https
// address) is empty.

const crypto = require("crypto");
const db = require("../db/db");
const config = require("../config");
const war = require("./war");

const TTL_MS = 12 * 3600000;

function secret() {
  const get = () => db.prepare("SELECT v FROM war_web WHERE k = 'secret'").get()?.v;
  if (!get()) db.prepare("INSERT OR IGNORE INTO war_web (k, v) VALUES ('secret', ?)").run(crypto.randomBytes(32).toString("base64url"));
  return get();
}
const mac = (body) => crypto.createHmac("sha256", secret()).update(body).digest("base64url");

// user: { id, name }
function sign(user, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ u: String(user.id), n: String(user.name ?? "").slice(0, 32), e: now + TTL_MS })).toString("base64url");
  return `${body}.${mac(body)}`;
}

// { id, name, expires } for a pass this bot signed that hasn't run out, else null.
function verify(pass, now = Date.now()) {
  const [body, sig, extra] = String(pass ?? "").split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(body)), got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  let p;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!p?.u || !(p.e > now)) return null;
  return { id: String(p.u), name: String(p.n ?? ""), expires: p.e };
}

const apiUrl = () => String(config.war?.webUrl ?? "").trim().replace(/\/+$/, "");
const isOn = () => /^https:\/\/[^/\s]+/.test(apiUrl());

// The map, signed in: #war/signin/<{ api, pass } as base64url>.
const signinUrl = (user, now) => `${war.MAP_URL}/signin/${Buffer.from(JSON.stringify({ api: apiUrl(), pass: sign(user, now) })).toString("base64url")}`;

// Signs everyone out: every pass made before this stops working.
const signOutAll = () => db.prepare("DELETE FROM war_web WHERE k = 'secret'").run();

module.exports = { TTL_MS, sign, verify, apiUrl, isOn, signinUrl, signOutAll };
