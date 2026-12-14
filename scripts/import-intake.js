// Copies the old Google Form intake responses into intake_responses.
//
//   node scripts/import-intake.js <rows.json> [--map "Sheet name=discordId"]... [--write]
//
// rows.json is the "Form Responses 1" sheet as a JSON array of arrays, header
// row first. It holds DOBs and legal names: keep it out of the repo and
// delete it after the import. Dry run unless --write. Values are copied
// exactly as typed. Members who already have an imported row are skipped,
// so it's safe to re-run.
require("dotenv").config();
const fs = require("fs");
const { REST, Routes } = require("discord.js");

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && !args[args.indexOf(a) - 1]?.startsWith("--map"));
const write = args.includes("--write");
const manual = new Map();
args.forEach((a, i) => {
  if (a !== "--map") return;
  const [name, id] = (args[i + 1] ?? "").split("=");
  if (name && /^\d{17,20}$/.test(id ?? "")) manual.set(name.trim().toLowerCase(), id);
  else console.error(`Ignoring bad --map "${args[i + 1]}" (want "Name=discordId").`);
});
if (!file) {
  console.error('Usage: node scripts/import-intake.js <rows.json> [--map "Name=discordId"]... [--write]');
  process.exit(1);
}

const intake = require("../src/lib/intake");
const imp = intake.spec.import;

// "11/15/2026 17:28:17" (the sheet's own clock, Eastern) -> SQLite UTC datetime.
function toSqlite(ts) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(String(ts).trim());
  if (!m) return null;
  const [mo, d, y, h, mi, s] = m.slice(1).map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  // Eastern offset at that moment (handles DST).
  const local = new Date(new Date(asUtc).toLocaleString("en-US", { timeZone: "America/New_York" }));
  const utc = new Date(new Date(asUtc).toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(asUtc + (utc - local)).toISOString().slice(0, 19).replace("T", " ");
}

async function fetchMembers() {
  const rest = new REST().setToken(process.env.DISCORD_TOKEN);
  const all = [];
  let after = "0";
  for (;;) {
    const page = await rest.get(Routes.guildMembers(process.env.GUILD_ID), { query: new URLSearchParams({ limit: "1000", after }) });
    all.push(...page);
    if (page.length < 1000) return all;
    after = page[page.length - 1].user.id;
  }
}

function matcher(members) {
  return (raw) => {
    const name = raw.trim().toLowerCase();
    if (manual.has(name)) return { id: manual.get(name), how: "--map" };
    const candidates = [name, ...[...name.matchAll(/\(([^)]+)\)/g)].map((m) => m[1].trim())];
    for (const c of candidates) {
      for (const [how, get] of [
        ["username", (m) => m.user.username],
        ["display name", (m) => m.user.global_name],
        ["nickname", (m) => m.nick]
      ]) {
        const hits = members.filter((m) => !m.user.bot && (get(m) ?? "").toLowerCase() === c);
        if (hits.length === 1) return { id: hits[0].user.id, tag: hits[0].user.username, how };
      }
    }
    return null;
  };
}

(async () => {
  const [header, ...rows] = JSON.parse(fs.readFileSync(file, "utf8"));
  const col = (h) => header.indexOf(h);
  const missing = [...intake.FIELDS.map((f) => f.header), imp.timestamp, imp.discordUsername].filter((h) => col(h) === -1);
  if (missing.length) console.warn("Headers not in the sheet (left blank):", missing.join(" | "));

  const members = await fetchMembers();
  console.log(`Fetched ${members.length} members. ${write ? "WRITING." : "Dry run (add --write to save)."}\n`);
  const match = matcher(members);
  let saved = 0;
  let unmatched = 0;
  const seen = new Set();

  for (const row of rows) {
    const cell = (h) => (col(h) === -1 ? "" : String(row[col(h)] ?? ""));
    const sheetName = cell(imp.discordUsername);
    if (!sheetName.trim()) continue;
    const hit = match(sheetName);
    const when = toSqlite(cell(imp.timestamp));
    if (!hit) {
      unmatched++;
      console.log(`UNMATCHED  "${sheetName}"  (${cell(imp.timestamp)})`);
      continue;
    }
    if (seen.has(hit.id)) {
      console.log(`DUPLICATE  "${sheetName}" -> ${hit.id}: an earlier row in this file already maps here; skipped`);
      continue;
    }
    seen.add(hit.id);

    const answers = {};
    for (const f of intake.FIELDS) answers[f.id] = cell(f.header);
    for (const step of intake.STEPS.filter(intake.isAgreementStep)) answers[intake.agreeKey(step)] = cell(step.agreeHeader);
    answers.form_date = cell(imp.formDate);
    answers.final_agreement = cell(imp.finalAgreement);
    answers.discord_username_on_form = sheetName;

    const already = intake.hasImported(hit.id);
    console.log(
      `${already ? "SKIP (done)" : "MATCH     "} "${sheetName}" -> ${hit.tag ?? ""} ${hit.id} via ${hit.how}, submitted ${when ?? "?"} UTC`
    );
    if (write && !already) {
      intake.insertImported(hit.id, answers, when);
      saved++;
    }
  }

  console.log(`\n${write ? `Saved ${saved}.` : "Nothing saved (dry run)."} Unmatched: ${unmatched}.`);
  if (unmatched) console.log('Fix unmatched rows with --map "Sheet name=discordId" and run again.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
