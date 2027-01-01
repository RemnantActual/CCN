// Builds the static GitHub Pages site into _site/ from site/ plus the bot's own
// data (config.json, tarot decks, verses, papers), so the handbook's catalog,
// game list, costs and limits always match what the bot is running.
// No dependencies: `node scripts/build-site.js` (or `npm run build-site`).
//
// Only public-safe parts of config.json are read here (catalog, rewards,
// costs, games, limits). Never pull in channel/role IDs or anything from .env.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SITE = path.join(ROOT, "site");
const OUT = path.join(ROOT, "_site");

const config = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
const siteCfg = JSON.parse(fs.readFileSync(path.join(SITE, "site.json"), "utf8"));
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const TAROT = readJson("src/lib/tarotDecks.json");
const VERSES = readJson("src/lib/verses.json");
const PAPERS = readJson("src/lib/papers.json");

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// JSON safe to drop inside <script>: no "</script>" or "<!--" can form.
const inlineJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

// ---------- shared vocab (mirrors src/lib/tokens.js, permissions.js, cyberware.js) ----------

const TIERS = [
  { key: "randoms", label: "Clearance Level 0", blurb: "New arrivals. Paperwork pending, finding their feet." },
  { key: "level1", label: "Clearance Level 1", blurb: "Cleared past the door, not yet an agent." },
  { key: "cognizants", label: "Clearance Level 2", blurb: "Onboarded agents. Expected to check in." },
  { key: "level3", label: "Clearance Level 3", blurb: "Agents who have earned more trust." },
  { key: "trustedFew", label: "Clearance Level 4", blurb: "Staff. Run orders, quests, vetting and check-ins." },
  { key: "council", label: "Clearance Level 5", blurb: "The Council. Leadership." }
];
const tierLabel = (k) => TIERS.find((t) => t.key === k)?.label ?? k;

const TOKENS = [
  { key: "red", label: "Red", tier: 1 },
  { key: "green", label: "Green", tier: 1 },
  { key: "blue", label: "Blue", tier: 1 },
  { key: "yellow", label: "Yellow", tier: 2 },
  { key: "cyan", label: "Cyan", tier: 2 },
  { key: "magenta", label: "Magenta", tier: 2 },
  { key: "spectrum", label: "Full Spectrum", tier: 3 }
];
const TIER_NAMES = { 1: "Tier I · Primary", 2: "Tier II · Secondary", 3: "Tier III" };
const RECIPES = [
  [{ red: 1, green: 1 }, "yellow"],
  [{ green: 1, blue: 1 }, "cyan"],
  [{ red: 1, blue: 1 }, "magenta"],
  [{ red: 1, green: 1, blue: 1 }, "spectrum"],
  [{ yellow: 1, blue: 1 }, "spectrum"],
  [{ cyan: 1, red: 1 }, "spectrum"],
  [{ magenta: 1, green: 1 }, "spectrum"]
];
const SLOTS = [
  ["ocular", "👁️ Ocular"], ["arms", "🦾 Arms"], ["hands", "🖐️ Hands"], ["nervous", "⚡ Nervous System"],
  ["head", "🧠 Head"], ["skeleton", "🦴 Skeleton"], ["circulatory", "🫀 Circulatory System"],
  ["skin", "🛡️ Skin"], ["legs", "🦿 Legs"]
];

const tokLabel = (k) => TOKENS.find((t) => t.key === k)?.label ?? k;
const TOKEN_ART = { spectrum: "full-spectrum" };
function tokIcon(k) {
  if (!TOKENS.some((t) => t.key === k)) return "";
  return `<img class="tok" src="{{ROOT}}assets/art/${TOKEN_ART[k] ?? k}.webp" width="20" height="20" alt="" loading="lazy">`;
}
const costHtml = (cost, plus = 0) =>
  `<span class="cost">${Object.entries(cost).map(([k, n]) => `${tokIcon(k)} ${n + plus} ${esc(tokLabel(k))}`).join(" + ")}</span>`;
const costText = (cost, plus = 0) => Object.entries(cost).map(([k, n]) => `${n + plus} ${tokLabel(k)}`).join(" + ");

// ---------- generated fragments ----------

const TIER_ART = { randoms: "vetting", level1: "level1", cognizants: "cognizant", level3: "level3", trustedFew: "trusted", council: "council" };
const ranks = `<ol class="tiers">${TIERS.map((t, i) =>
  `<li>${TIER_ART[t.key] ? `<img src="{{ROOT}}assets/art/${TIER_ART[t.key]}.webp" width="160" height="160" alt="" loading="lazy">` : ""}<span class="lvl">Level ${i}</span><b>${esc(t.label)}</b><small>${esc(t.blurb)}</small></li>`
).join("")}</ol>`;

const vetting = `<ul>${(config.vettingChecklist ?? []).map((v) => `<li>${esc(v)}</li>`).join("")}</ul>`;

const tokensTable = `<div class="table-wrap"><table><thead><tr><th>Token</th><th>Tier</th></tr></thead><tbody>${TOKENS.map((t) =>
  `<tr><td>${tokIcon(t.key)} ${esc(t.label)}</td><td class="muted">${TIER_NAMES[t.tier]}</td></tr>`
).join("")}</tbody></table></div>`;

const fusions = `<div class="table-wrap"><table><thead><tr><th>Combine</th><th>Get</th></tr></thead><tbody>${RECIPES.map(([inputs, out]) =>
  `<tr><td>${Object.keys(inputs).map((k) => `${tokIcon(k)} ${esc(tokLabel(k))}`).join(" + ")}</td><td>${tokIcon(out)} ${esc(tokLabel(out))}</td></tr>`
).join("")}</tbody></table></div>`;

const customRole = (config.rewards ?? []).find((r) => r.grants?.customRole);
const customRoleCost = customRole
  ? `${costText(customRole.cost)} for your first, ${costText(customRole.cost, 1)} for your second, ${costText(customRole.cost, 2)} for your third, and so on`
  : "the price shown in Rewards";
const editCost = config.customRoles?.editCost ? costText(config.customRoles.editCost) : "a small fee";

const questRanks = `<div class="table-wrap"><table><thead><tr><th>Quest rank</th><th>Who can take it</th></tr></thead><tbody>${Object.entries(config.quests?.ranks ?? {}).map(([r, tier]) =>
  `<tr><td><b>${esc(r)}</b></td><td>${esc(tierLabel(tier))} and up</td></tr>`
).join("")}</tbody></table></div>`;

const cw = config.cyberware ?? {};
const catalog = cw.catalog ?? [];
const caps = [];
{
  let cap = cw.maxInstalls ?? 3;
  for (const t of TIERS) {
    if (cw.maxInstallsByTier?.[t.key] != null) cap = cw.maxInstallsByTier[t.key];
    caps.push([t.label, cap]);
  }
}
const cyberLimits = caps.map(([l, n]) => `${l} ${n}`).join(", ");
const rewardFor = (id) => (config.rewards ?? []).find((r) => r.grants?.cyberware === id);
const cyberware = SLOTS.filter(([k]) => catalog.some((c) => c.slot === k)).map(([k, label]) => `
  <h3>${esc(label)}</h3>
  <div class="table-wrap"><table><thead><tr><th>Piece</th><th>What it does</th><th>Cost</th></tr></thead><tbody>${catalog.filter((c) => c.slot === k).map((c) => {
    const r = rewardFor(c.id);
    return `<tr><td class="nowrap"><b>${esc(c.name)}</b></td><td class="muted">${esc(c.description)}</td><td>${r ? costHtml(r.cost) : `<span class="muted">Staff only</span>`}</td></tr>`;
  }).join("")}</tbody></table></div>`).join("");

const games = [...(config.gameTags ?? [])].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
const gamesHtml = `<ul class="tag-list">${games.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>`;

const joinButton = siteCfg.inviteUrl
  ? `<a class="btn solid" href="${esc(siteCfg.inviteUrl)}" rel="noopener">Join the server</a>`
  : "";
// The intake lives in the bot now (/m → Intake), not a web form.
const intakeLink = `<p>In the server, run <b>/m</b> → <b>Intake</b>.</p>`;

const VARS = {
  RANKS: ranks,
  VETTING: vetting,
  CHECKIN_HOURS: esc(config.ccn?.checkInIntervalHours ?? 24),
  TOKENS: tokensTable,
  FUSIONS: fusions,
  CUSTOM_ROLE_COST: esc(customRoleCost),
  EDIT_COST: esc(editCost),
  QUEST_RANKS: questRanks,
  MAX_BOUNTIES: esc(config.quests?.maxOpenBountiesPerMember ?? 3),
  CYBER_LIMITS: esc(cyberLimits),
  CYBERWARE: cyberware,
  GAMES: gamesHtml,
  JOIN_BUTTON: joinButton,
  INTAKE_LINK: intakeLink,
  CYBER_COUNT: catalog.length,
  SLOT_COUNT: new Set(catalog.map((c) => c.slot)).size,
  GAME_COUNT: games.length,
  VERSE_COUNT: VERSES.length,
  PAPER_COUNT: PAPERS.length,
  TOPIC_COUNT: new Set(PAPERS.map((p) => p.topic)).size,
  TAROT_JSON: inlineJson(TAROT),
  VERSES_JSON: inlineJson(VERSES),
  PAPERS_JSON: inlineJson(PAPERS)
};

// ---------- layout ----------

const NAV = [
  ["index.html", "Home"],
  ["handbook.html", "Handbook"],
  ["library/tarot.html", "Tarot"],
  ["library/verses.html", "Verses"],
  ["library/papers.html", "Papers"]
];
const SERVER = "Outer Heaven [Remnant Division]";
const BOARD = "https://remnantactual.github.io/MessageBoard/";

// The name glitches as the page opens, then now and then (every 5 to 11 seconds) while the page is in view.
// Nothing moves for people who've asked their device for less motion.
const GLITCH = `{
  const name = document.querySelector(".name[data-text]");
  if (name && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const glitch = () => { name.classList.remove("glitching"); void name.offsetWidth; name.classList.add("glitching"); };
    name.addEventListener("animationend", (e) => { if (e.target === name) name.classList.remove("glitching"); });
    let timer = 0;
    const again = () => { clearTimeout(timer); timer = setTimeout(() => { glitch(); again(); }, 5000 + Math.random() * 6000); };
    document.addEventListener("visibilitychange", () => document.hidden ? clearTimeout(timer) : again());
    setTimeout(glitch, 500);
    again();
  }
}`;

function layout(rel, meta, body) {
  const root = "../".repeat(rel.split("/").length - 1);
  const title = rel === "index.html" ? SERVER : `${meta.title} · ${SERVER}`;
  const tabs = NAV.map(([href, label]) =>
    `<a href="${root}${href}"${href === rel ? ' aria-current="page"' : ""}>${label}</a>`
  ).join("");
  const out = `<a href="${BOARD}">Message board</a>` + (siteCfg.inviteUrl ? `<a href="${esc(siteCfg.inviteUrl)}" rel="noopener">Join the Discord</a>` : "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(meta.description)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(meta.description)}">
<meta property="og:image" content="https://remnantactual.github.io/CCN/assets/share.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#000000">
<link rel="icon" href="${root}assets/uplink.png">
<link rel="preload" href="${root}assets/fonts/chakra-petch-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${root}assets/fonts/share-tech-mono.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}assets/style.css">
</head>
<body>
<header class="masthead"><div class="wrap">
  <a class="brand" href="${root}index.html"><img src="${root}assets/uplink.png" alt="" width="44" height="44"><span><span class="name" data-text="Outer Heaven">Outer Heaven</span><span class="unit">Remnant Division</span></span></a>
  <nav class="out" aria-label="Outer Heaven">${out}</nav>
</div></header>
<nav class="tabs" aria-label="Site"><div class="wrap">${tabs}</div></nav>
<main class="wrap">
${body.replace(/\{\{ROOT\}\}/g, root)}
</main>
<footer><div class="wrap">
  <span>${esc(SERVER)} · CCN, the Compulsion Canary Network</span>
  <span>Made by <a href="https://remnantactual.github.io/">Remnant Actual</a></span>
</div></footer>
<script>${GLITCH}</script>
</body>
</html>
`;
}

// ---------- build ----------

function walk(dir, base = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(path.join(dir, d.name), base + d.name + "/") : [base + d.name]
  );
}
function write(rel, content) {
  const p = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

fs.rmSync(OUT, { recursive: true, force: true });

const pagesDir = path.join(SITE, "pages");
for (const rel of walk(pagesDir).filter((f) => f.endsWith(".html"))) {
  let src = fs.readFileSync(path.join(pagesDir, rel), "utf8");
  const meta = {
    title: src.match(/<!--\s*title:\s*(.*?)\s*-->/)?.[1] ?? "",
    description: src.match(/<!--\s*description:\s*(.*?)\s*-->/)?.[1] ?? ""
  };
  src = src.replace(/<!--\s*(title|description):.*?-->\n?/g, "");
  src = src.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => {
    if (k === "ROOT") return m; // resolved per page in layout()
    if (!(k in VARS)) throw new Error(`${rel}: unknown placeholder ${m}`);
    return String(VARS[k]);
  });
  write(rel, layout(rel, meta, src));
}

for (const rel of walk(path.join(SITE, "assets"))) {
  write("assets/" + rel, fs.readFileSync(path.join(SITE, "assets", rel)));
}

// Upright card images only; the pages rotate them for reversed draws.
let images = 0;
for (const deck of Object.keys(TAROT)) {
  const dir = path.join(ROOT, "assets", "tarot", deck);
  for (const f of fs.readdirSync(dir).filter((f) => /^\d\d\.jpg$/.test(f))) {
    write(`assets/tarot/${deck}/${f}`, fs.readFileSync(path.join(dir, f)));
    images++;
  }
}

write(".nojekyll", "");
console.log(`Built _site/: ${walk(pagesDir).length} pages, ${images} tarot images.`);
