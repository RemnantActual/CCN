// Posts for the public message board (github.com/RemnantActual/RemnantDivision, the board/ page).
// Each post is an open issue in that repo; the page reads them from GitHub's API
// and only shows ones opened by the repo's owner, so SITE_GITHUB_TOKEN has to be
// the owner's token. An issue titled "Notice" is the banner, and one titled
// "Front: Automatons" (or Terminids, Illuminate) gives the whole board that
// faction's colours while it's open.

const REPO = "RemnantActual/RemnantDivision";
const OWNER = REPO.split("/")[0];
const PAGE_URL = "https://remnantactual.github.io/RemnantDivision/board/"
const NOTICE = /^\s*notice\s*(?::|$)\s*/i; // same rule as the page
const LORE = /^\s*lore\s*:\s*/i; // "Lore: Title" goes on the Lore tab; same rule as the page
const PROJECT = /^\s*project\s*:\s*/i; // "Project: Title" goes on the Projects tab; same rule as the page
const FRONT = /^\s*front\s*(?::|$)\s*/i; // "Front: Automatons" sets the board's colours; same rule as the page
const SONGS = /^Songs \d{4}$/; // data for the Song of the Day tab, see lib/songs.js; not a post
const CACHE_MS = 30 * 1000;

// "@name" in an issue notifies that GitHub user, and "@everyone" is somebody's
// account. An invisible character after the @ stops that; unguard() takes it back
// out when a post is opened for editing.
const guard = (s) => s.replace(/(^|[^\w/])@(?=\w)/g, "$1@⁠");
const unguard = (s) => s.replace(/@⁠/g, "@");

// What the page's stylesheet and script know, by name.
const COLORS = ["none", "purple", "blue", "green", "gold", "orange", "red", "grey"];
const LOOKS = ["none", "signal", "horizon", "candle", "terminal", "breach", "halo", "directive", "token", "glyph"];
const STATUSES = ["active", "planned", "paused", "done"];
const FRONTS = ["terminids", "automatons", "illuminate"];
// A post's settings are hidden comments on its first lines, which GitHub never
// displays: "<!-- color: red -->". "order" marks one that belongs to an /a Order,
// and "front" is the faction a Front post or an order gives the board.
const SETTINGS = ["color", "date", "look", "status", "due", "order", "front"];
const SETTING_LINE = /^\s*<!-- (color|date|look|status|due|order|front): ([^\n]*?) -->[^\S\n]*(?:\n|$)/;

// "2026-12-31" or "12/31/26" -> "2026-12-31"; empty -> null.
function toDate(text) {
  const t = text.trim();
  if (!t) return null;
  const iso = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d\d)$/);
  const [y, m, d] = iso ? iso.slice(1) : us ? [us[3].padStart(4, "20"), us[1], us[2]] : [];
  const date = y && `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const real = date && new Date(`${date}T00:00Z`);
  if (!real || Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== date) throw new Error(`"${t}" isn't a date I can read. Type it like 12/31/26.`);
  return date;
}

// People type Discord's formatting. GitHub shares most of it, but reads __x__ as
// bold and doesn't know -# small text. Code and links are left alone.
const PROTECTED = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s<>)]+?(?=__(?:[\s.,!?]|$)|[\s<>)]|$)/g;
function outsideCode(text, change) {
  const kept = [];
  const held = text.replace(PROTECTED, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  return change(held).replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
}
const toGitHub = (text) => outsideCode(text, (t) => t
  .replace(/^-# (.+)$/gm, "<sub>$1</sub>")
  .replace(/__(?=\S)(.+?)(?<=\S)__/g, "<ins>$1</ins>"));
const toDiscord = (text) => outsideCode(text, (t) => t
  .replace(/^<sub>(.+)<\/sub>$/gm, "-# $1")
  .replace(/<ins>(.+?)<\/ins>/g, "__$1__"));

const writeBody = (body, settings = {}) =>
  SETTINGS.filter((k) => settings[k] && settings[k] !== "none").map((k) => `<!-- ${k}: ${settings[k]} -->\n`).join("") + guard(toGitHub(body));
function readBody(raw) {
  let text = (raw ?? "").replace(/\r\n/g, "\n");
  const settings = {};
  for (let m; (m = text.match(SETTING_LINE)); text = text.slice(m[0].length)) settings[m[1]] = m[2];
  return { settings, body: toDiscord(unguard(text)) };
}

const isConnected = () => Boolean(process.env.SITE_GITHUB_TOKEN);

async function github(method, path, body) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/issues${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.SITE_GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "CCN"
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  if (res.ok) return res.json();
  if (res.status === 401) throw new Error("GitHub rejected the token. It may have expired.");
  if (res.status === 403 || res.status === 404) throw new Error("The GitHub token can't change issues on the RemnantDivision repo.");
  throw new Error(`GitHub answered ${res.status}.`);
}

const toPost = (issue) => {
  const isNotice = NOTICE.test(issue.title);
  const isLore = LORE.test(issue.title);
  const isProject = PROJECT.test(issue.title);
  const isFront = FRONT.test(issue.title);
  const title = unguard(issue.title.replace(NOTICE, "").replace(LORE, "").replace(PROJECT, "").replace(FRONT, "")).trim();
  const { body, settings } = readBody(issue.body);
  return { id: issue.number, isNotice, isLore, isProject, isFront, title, body, settings, at: settings.date ?? issue.created_at?.slice(0, 10), label: isNotice ? `Notice: ${title || body.replace(/\s+/g, " ")}` : title };
};

// Short cache so autocomplete doesn't call GitHub on every keystroke.
let cache = { at: 0, posts: [] };
async function openIssues() {
  const issues = await github("GET", `?state=open&creator=${OWNER}&per_page=100`);
  return issues.filter((i) => !i.pull_request);
}
async function list() {
  if (Date.now() - cache.at < CACHE_MS) return cache.posts;
  cache = { at: Date.now(), posts: (await openIssues()).filter((i) => !SONGS.test(i.title)).map(toPost).filter((p) => !p.settings.order && !p.isFront) };
  return cache.posts;
}
const forget = () => { cache = { at: 0, posts: [] }; };

async function create(title, body, settings) {
  const issue = await github("POST", "", { title: guard(title), body: writeBody(body, settings) });
  forget();
  if (issue.user.login !== OWNER) await github("PATCH", `/${issue.number}`, { state: "closed" }).catch(() => {}); // nobody would ever see it
  if (issue.user.login !== OWNER) throw new Error(`The token belongs to ${issue.user.login}, so the page won't show this. It needs to be ${OWNER}'s token.`);
  return issue.number;
}
const postNotice = (body, settings) => create("Notice", body, settings);
const postAnnouncement = create;
const postLore = (title, body) => create(`Lore: ${title}`, body);
const postProject = (title, body, settings) => create(`Project: ${title}`, body, settings);

// Replaces all of the post's settings, so pass the ones it should keep too.
async function edit(id, { title, body, settings }) {
  await github("PATCH", `/${id}`, { ...(title && { title: guard(title) }), body: writeBody(body, settings) });
  forget();
}
// Closing hides a post from the page; reopening the issue brings it back.
async function remove(id) {
  await github("PATCH", `/${id}`, { state: "closed" });
  forget();
}

async function restore(id) {
  await github("PATCH", `/${id}`, { state: "open" });
  forget();
}

// The active /a Order, kept in step by lib/orders/siteOrder.js.
const listOrders = async () => (await openIssues()).map((i) => ({ id: i.number, order: readBody(i.body).settings.order })).filter((o) => o.order);
async function saveOrder(id, { title, body, due, order, front }) {
  if (!id) return create(`Order: ${title}`, body, { due, order, front });
  await edit(id, { title: `Order: ${title}`, body, settings: { due, order, front } });
  return id;
}

// The board's standing faction colours: the newest open Front post, as the page
// reads it (its front line, or else the faction named in its title). An active
// order's own front wins over this on the page.
const frontOf = (post) => (FRONTS.includes(post.settings.front) ? post.settings.front : FRONTS.find((f) => post.title.toLowerCase().includes(f)) ?? null);
const openFronts = async () => (await openIssues()).filter((i) => FRONT.test(i.title)).map(toPost);
async function getFront() {
  const [newest] = await openFronts();
  return newest ? frontOf(newest) : null;
}
// Keeps at most one Front post open: the newest is reused for a faction, the
// rest are closed. null closes them all, and the board goes back to normal.
async function setFront(faction) {
  if (faction !== null && !FRONTS.includes(faction)) throw new Error(`"${faction}" isn't a front.`);
  const [keep, ...rest] = await openFronts();
  const old = faction ? rest : [keep, ...rest].filter(Boolean);
  if (faction) {
    const title = `Front: ${faction[0].toUpperCase() + faction.slice(1)}`;
    const body = "Faction colours for the board. Close this issue to go back to normal.";
    if (keep) await edit(keep.id, { title, body, settings: { front: faction } });
    else await create(title, body, { front: faction });
  }
  for (const post of old) await github("PATCH", `/${post.id}`, { state: "closed" });
  forget();
}

const saveIssue = (number, data) => github(number ? "PATCH" : "POST", number ? `/${number}` : "", data);

module.exports = { SONGS, openIssues, saveIssue, PAGE_URL, COLORS, LOOKS, STATUSES, FRONTS, toDate, readBody, writeBody, isConnected, list, postNotice, postAnnouncement, postLore, postProject, edit, remove, restore, listOrders, saveOrder, getFront, setFront, forget };
