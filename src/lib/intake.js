const { EmbedBuilder, MessageFlags } = require("discord.js");
const db = require("../db/db");
const config = require("../config");
const spec = require("../../intake.json");
const { getMemberTier, isCouncil, TIER_LABELS } = require("./permissions");

// The Remnant Division intake form, stored in intake_responses. intake.json
// defines the steps and fields; both the /m Intake flow and
// scripts/import-intake.js (the old Google Form's answers) read it.

const STEPS = spec.steps;
const FIELDS = STEPS.flatMap((s) => s.fields);
const RESTRICTED = new Set(spec.councilOnlyFields ?? []);
const INTAKE_ITEM = "Background intake complete";
const AGREED = "I agree";

const isAgreementStep = (step) => Array.isArray(step.articles);
const agreeKey = (step) => `${step.id}_agree`;

function visibleSteps(answers) {
  return STEPS.filter((s) => !s.showIf || answers[s.showIf.field] === s.showIf.equals);
}

function stepComplete(step, answers) {
  const filled = step.fields.every((f) => !f.required || String(answers[f.id] ?? "").trim() !== "");
  return filled && (!isAgreementStep(step) || answers[agreeKey(step)] === AGREED);
}

const allComplete = (answers) => visibleSteps(answers).every((s) => stepComplete(s, answers));

// Loose M/D/YYYY check: catches typos, not a real-age gate.
function validDate(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim());
  if (!m) return false;
  const [month, day, year] = m.slice(1).map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1900 && year <= new Date().getFullYear();
}

// ---- storage ----

const parse = (row) => (row ? { ...row, answers: JSON.parse(row.answers) } : null);

function getDraft(discordId) {
  return parse(db.prepare("SELECT * FROM intake_responses WHERE discord_id = ? AND status = 'draft' ORDER BY id DESC LIMIT 1").get(discordId));
}

function getLatest(discordId) {
  return parse(
    db
      .prepare("SELECT * FROM intake_responses WHERE discord_id = ? AND status = 'submitted' ORDER BY submitted_at DESC, id DESC LIMIT 1")
      .get(discordId)
  );
}

// The member's open draft, or a new one. A redo starts from the last
// submitted answers, minus the agreements and signature, which are given fresh.
function ensureDraft(discordId) {
  const draft = getDraft(discordId);
  if (draft) return draft;
  const seed = { ...(getLatest(discordId)?.answers ?? {}) };
  for (const step of STEPS.filter(isAgreementStep)) {
    delete seed[agreeKey(step)];
    for (const f of step.fields) delete seed[f.id];
  }
  delete seed.legal_name;
  delete seed.final_agreement;
  delete seed.form_date;
  const { lastInsertRowid } = db.prepare("INSERT INTO intake_responses (discord_id, answers) VALUES (?, ?)").run(discordId, JSON.stringify(seed));
  return parse(db.prepare("SELECT * FROM intake_responses WHERE id = ?").get(lastInsertRowid));
}

function saveAnswers(draft, patch) {
  draft.answers = { ...draft.answers, ...patch };
  db.prepare("UPDATE intake_responses SET answers = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(draft.answers), draft.id);
  return draft;
}

function tickVetting(discordId) {
  const index = config.vettingChecklist.indexOf(INTAKE_ITEM);
  if (index === -1) return;
  const row = db.prepare("SELECT vetting_checklist FROM users WHERE discord_id = ?").get(discordId);
  const completed = new Set(row ? JSON.parse(row.vetting_checklist) : []);
  completed.add(index);
  const json = JSON.stringify([...completed]);
  db.prepare(`
    INSERT INTO users (discord_id, vetting_checklist, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(discord_id) DO UPDATE SET vetting_checklist = ?, updated_at = datetime('now')
  `).run(discordId, json, json);
}

function submitDraft(draft) {
  saveAnswers(draft, { final_agreement: spec.finalAgreement });
  db.prepare(`
    UPDATE intake_responses
    SET status = 'submitted', submitted_at = datetime('now'), legal_name = ?, dob = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(draft.answers.legal_name ?? null, draft.answers.dob ?? null, draft.id);
  tickVetting(draft.discord_id);
  return getLatest(draft.discord_id);
}

// A response copied from the Google Form. submittedAt is an SQLite datetime.
function insertImported(discordId, answers, submittedAt) {
  db.prepare(`
    INSERT INTO intake_responses (discord_id, status, source, answers, legal_name, dob, submitted_at)
    VALUES (?, 'submitted', 'google_form', ?, ?, ?, ?)
  `).run(discordId, JSON.stringify(answers), answers.legal_name || null, answers.dob || null, submittedAt);
  tickVetting(discordId);
}

const hasImported = (discordId) =>
  !!db.prepare("SELECT 1 FROM intake_responses WHERE discord_id = ? AND source = 'google_form'").get(discordId);

// ---- display ----

const MAX_FIELD = 1024;
const MAX_EMBED_TOTAL = 5800;

// The submitted intake as embed fields. Council-only fields (DOB, legal name)
// are masked unless includeRestricted.
function intakeEmbed(user, row, { includeRestricted, tierLabel } = {}) {
  const a = row.answers;
  const fields = [];
  for (const step of visibleSteps(a)) {
    if (isAgreementStep(step)) continue;
    for (const f of step.fields) {
      if (f.id === "legal_name") continue;
      const raw = String(a[f.id] ?? "").trim();
      const value = RESTRICTED.has(f.id) && !includeRestricted ? "🔒 Council only" : raw || "—";
      fields.push({ name: f.label.replace(/ \(optional\)$/, ""), value, inline: value.length <= 40 });
    }
  }
  const sections = STEPS.filter(isAgreementStep)
    .map((s) => {
      const initials = String(a[s.fields[0].id] ?? "").trim();
      return `${a[agreeKey(s)] === AGREED ? "✅" : "⬜"} ${s.label}${initials ? ` — ${initials}` : ""}`;
    })
    .join("\n");
  fields.push({ name: "Agreements", value: sections, inline: false });
  fields.push({
    name: "Signature",
    value: includeRestricted ? String(a.legal_name ?? "").trim() || "—" : "🔒 Council only",
    inline: true
  });
  if (a.form_date) fields.push({ name: "Date on form", value: String(a.form_date), inline: true });
  fields.push({ name: "Final agreement", value: String(a.final_agreement ?? "").trim() || "—", inline: false });

  for (const f of fields) if (f.value.length > MAX_FIELD) f.value = f.value.slice(0, MAX_FIELD - 1) + "…";
  // Discord caps all embed text in a message at 6000: trim the longest answers.
  const total = () => fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  while (total() > MAX_EMBED_TOTAL) {
    const longest = fields.reduce((x, y) => (y.value.length > x.value.length ? y : x));
    longest.value = longest.value.slice(0, Math.max(50, longest.value.length - 200)) + "…";
  }

  const submitted = row.submitted_at ? `<t:${Math.floor(Date.parse(row.submitted_at.replace(" ", "T") + "Z") / 1000)}:f>` : "unknown";
  const source = row.source === "google_form" ? " · copied from the Google Form" : "";
  return new EmbedBuilder()
    .setTitle(`Intake — ${user.tag ?? user.username}`)
    .setDescription(`<@${user.id}>${tierLabel ? ` · ${tierLabel}` : ""}\nSubmitted ${submitted}${source}`)
    .setColor(0x8b0000)
    .addFields(fields);
}

// Ephemeral "View intake" for Council tools (/a Vetting, /m Status).
// Sends an ephemeral reply; only Council sees DOB and legal name.
function replyWithIntake(interaction, user) {
  const row = getLatest(user.id);
  if (!row) return interaction.reply({ content: `No intake on file for **${user.tag}**.`, flags: MessageFlags.Ephemeral });
  const includeRestricted = !!interaction.member && isCouncil(interaction.member);
  return interaction.reply({ embeds: [intakeEmbed(user, row, { includeRestricted })], flags: MessageFlags.Ephemeral });
}

// Posts a fresh submission to the Council channel. Call only after acking.
async function postToCouncil(client, user, row) {
  const channel = await client.channels.fetch(config.channels.intake).catch(() => null);
  if (!channel) {
    console.error("Intake: Council channel not found:", config.channels.intake);
    return;
  }
  const home = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
  const member = home ? await home.members.fetch(user.id).catch(() => null) : null;
  const tier = getMemberTier(member);
  const tierLabel = tier ? TIER_LABELS[tier] : "No tier";
  await channel.send({
    content: `📋 New intake from <@${user.id}> — vetting item "${INTAKE_ITEM}" ticked.`,
    embeds: [intakeEmbed(user, row, { includeRestricted: true, tierLabel })],
    allowedMentions: { parse: [] }
  });
}

module.exports = {
  spec,
  STEPS,
  FIELDS,
  AGREED,
  INTAKE_ITEM,
  isAgreementStep,
  agreeKey,
  visibleSteps,
  stepComplete,
  allComplete,
  validDate,
  getDraft,
  getLatest,
  ensureDraft,
  saveAnswers,
  submitDraft,
  insertImported,
  hasImported,
  intakeEmbed,
  replyWithIntake,
  postToCouncil
};
