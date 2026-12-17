// Posts for the public message board (github.com/RemnantActual/MessageBoard).
// Each post is an open issue in that repo; the page reads them from GitHub's API
// and only shows ones opened by the repo's owner, so SITE_GITHUB_TOKEN has to be
// the owner's token. An issue titled "Notice" is the banner.

const REPO = "RemnantActual/MessageBoard";
const OWNER = REPO.split("/")[0];
const PAGE_URL = "https://remnantactual.github.io/MessageBoard/";
const NOTICE = /^\s*notice\s*(?::|$)\s*/i; // same rule as the page
const CACHE_MS = 30 * 1000;

// "@name" in an issue notifies that GitHub user, and "@everyone" is somebody's
// account. An invisible character after the @ stops that; unguard() takes it back
// out when a post is opened for editing.
const guard = (s) => s.replace(/(^|[^\w/])@(?=\w)/g, "$1@⁠");
const unguard = (s) => s.replace(/@⁠/g, "@");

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
  const title = unguard(issue.title.replace(NOTICE, "")).trim();
  const body = unguard(issue.body ?? "");
  return { id: issue.number, isNotice, title, body, label: isNotice ? `Notice: ${title || body.replace(/\s+/g, " ")}` : title };
};

// Short cache so autocomplete doesn't call GitHub on every keystroke.
let cache = { at: 0, posts: [] };
async function list() {
  if (Date.now() - cache.at < CACHE_MS) return cache.posts;
  const issues = await github("GET", `?state=open&creator=${OWNER}&per_page=100`);
  cache = { at: Date.now(), posts: issues.filter((i) => !i.pull_request).map(toPost) };
  return cache.posts;
}
const forget = () => { cache = { at: 0, posts: [] }; };

async function create(title, body) {
  const issue = await github("POST", "", { title: guard(title), body: guard(body) });
  forget();
  if (issue.user.login !== OWNER) throw new Error(`The token belongs to ${issue.user.login}, so the page won't show this. It needs to be ${OWNER}'s token.`);
}
const postNotice = (body) => create("Notice", body);
const postAnnouncement = (title, body) => create(title, body);

async function edit(id, { title, body }) {
  await github("PATCH", `/${id}`, { ...(title && { title: guard(title) }), body: guard(body) });
  forget();
}
// Closing hides a post from the page; reopening the issue brings it back.
async function remove(id) {
  await github("PATCH", `/${id}`, { state: "closed" });
  forget();
}

module.exports = { PAGE_URL, isConnected, list, postNotice, postAnnouncement, edit, remove, forget, guard, unguard };
