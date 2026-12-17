// Posts for the public message board (github.com/RemnantActual/MessageBoard).
// Each post is an open issue in that repo; the page reads them from GitHub's API
// and only shows ones opened by the repo's owner, so SITE_GITHUB_TOKEN has to be
// the owner's token. An issue titled "Notice" is the banner.

const REPO = "RemnantActual/MessageBoard";
const OWNER = REPO.split("/")[0];
const PAGE_URL = "https://remnantactual.github.io/MessageBoard/";
const NOTICE = /^\s*notice\s*(?::|$)\s*/i; // same rule as the page
const LORE = /^\s*lore\s*:\s*/i; // "Lore: Title" goes on the Lore tab; same rule as the page
const SONGS = /^Songs \d{4}$/; // data for the Song of the Day tab, see lib/songs.js; not a post
const CACHE_MS = 30 * 1000;

// "@name" in an issue notifies that GitHub user, and "@everyone" is somebody's
// account. An invisible character after the @ stops that; unguard() takes it back
// out when a post is opened for editing.
const guard = (s) => s.replace(/(^|[^\w/])@(?=\w)/g, "$1@⁠");
const unguard = (s) => s.replace(/@⁠/g, "@");

// Banner colours, by the names the page's stylesheet knows. Stored as a hidden
// comment on the post's first line, which GitHub never displays.
const COLORS = ["none", "purple", "blue", "green", "gold", "orange", "red", "grey"];
const COLOR_LINE = /^<!-- color: (\w+) -->\r?\n/;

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

const writeBody = (body, color) =>
  (COLORS.includes(color) && color !== "none" ? `<!-- color: ${color} -->\n` : "") + guard(toGitHub(body));
function readBody(raw) {
  const text = (raw ?? "").replace(/\r\n/g, "\n");
  const color = text.match(COLOR_LINE)?.[1];
  return { color: COLORS.includes(color) ? color : "none", body: toDiscord(unguard(text.replace(COLOR_LINE, ""))) };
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
  if (res.status === 403 || res.status === 404) throw new Error("The GitHub token can't change issues on the MessageBoard repo.");
  throw new Error(`GitHub answered ${res.status}.`);
}

const toPost = (issue) => {
  const isNotice = NOTICE.test(issue.title);
  const isLore = LORE.test(issue.title);
  const title = unguard(issue.title.replace(NOTICE, "").replace(LORE, "")).trim();
  const { body, color } = readBody(issue.body);
  return { id: issue.number, isNotice, isLore, title, body, color, label: isNotice ? `Notice: ${title || body.replace(/\s+/g, " ")}` : title };
};

// Short cache so autocomplete doesn't call GitHub on every keystroke.
let cache = { at: 0, posts: [] };
async function openIssues() {
  const issues = await github("GET", `?state=open&creator=${OWNER}&per_page=100`);
  return issues.filter((i) => !i.pull_request);
}
async function list() {
  if (Date.now() - cache.at < CACHE_MS) return cache.posts;
  cache = { at: Date.now(), posts: (await openIssues()).filter((i) => !SONGS.test(i.title)).map(toPost) };
  return cache.posts;
}
const forget = () => { cache = { at: 0, posts: [] }; };

async function create(title, body, color) {
  const issue = await github("POST", "", { title: guard(title), body: writeBody(body, color) });
  forget();
  if (issue.user.login !== OWNER) throw new Error(`The token belongs to ${issue.user.login}, so the page won't show this. It needs to be ${OWNER}'s token.`);
  return issue.number;
}
const postNotice = (body, color) => create("Notice", body, color);
const postAnnouncement = create;
const postLore = (title, body) => create(`Lore: ${title}`, body);

async function edit(id, { title, body, color }) {
  await github("PATCH", `/${id}`, { ...(title && { title: guard(title) }), body: writeBody(body, color) });
  forget();
}
// Closing hides a post from the page; reopening the issue brings it back.
async function remove(id) {
  await github("PATCH", `/${id}`, { state: "closed" });
  forget();
}

const saveIssue = (number, data) => github(number ? "PATCH" : "POST", number ? `/${number}` : "", data);

module.exports = { SONGS, openIssues, saveIssue, PAGE_URL, COLORS, isConnected, list, postNotice, postAnnouncement, postLore, edit, remove, forget };
