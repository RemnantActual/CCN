const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder
} = require("discord.js");
const intake = require("../../intake");

// /m → Intake: the Remnant Division intake form, one modal per step. Every
// answer is saved to the member's draft as soon as a modal is submitted, so a
// dismissed menu picks up where it stopped. See src/lib/intake.js.

const PREFIX = "mn:intake:";
const STEP_PREFIX = PREFIX + "step:";
const AGREE_PREFIX = PREFIX + "agree:";
const MODAL_PREFIX = PREFIX + "modal:";
const HUB_ID = PREFIX + "hub";
const REVIEW_ID = PREFIX + "review";
const SUBMIT_ID = PREFIX + "submit";
const VIEW_ID = PREFIX + "view";

const BUTTONS_PER_ROW = 5;

const findStep = (id) => intake.STEPS.find((s) => s.id === id);

function rows(buttons) {
  const out = [];
  for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) out.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + BUTTONS_PER_ROW)));
  return out;
}

function hubPayload(draft, notice) {
  const a = draft.answers;
  const steps = intake.visibleSteps(a);
  const lines = steps.map((s) => `${intake.stepComplete(s, a) ? "✅" : "⬜"} ${s.title ?? s.label}`);
  const ready = intake.allComplete(a);
  const content = [
    "**Remnant Division Intake** — your first step out of Vetting.",
    notice ? `\n${notice}` : "",
    "\n" + lines.join("\n"),
    ready ? "\nAll steps done — review and submit when you're ready." : "\nPick a step. Your answers save as you go. Only Council sees your date of birth and legal name. Trusted Few get a heads-up on your birthday, never your age."
  ].join("\n");

  const buttons = steps.map((s) =>
    new ButtonBuilder()
      .setCustomId(STEP_PREFIX + s.id)
      .setLabel(s.label)
      .setStyle(intake.stepComplete(s, a) ? ButtonStyle.Success : ButtonStyle.Secondary)
  );
  buttons.push(new ButtonBuilder().setCustomId(REVIEW_ID).setLabel("Review & submit").setStyle(ButtonStyle.Primary).setDisabled(!ready));
  return { content, embeds: [], components: rows(buttons) };
}

function submittedPayload(row) {
  const when = Math.floor(Date.parse(row.submitted_at.replace(" ", "T") + "Z") / 1000);
  return {
    content: `**Remnant Division Intake** — submitted <t:${when}:D>. Council has it. Intake is one-time: once it's done, it's done.`,
    embeds: [],
    components: rows([new ButtonBuilder().setCustomId(VIEW_ID).setLabel("View my intake").setEmoji("📋").setStyle(ButtonStyle.Secondary)])
  };
}

function buildModal(step, answers) {
  const modal = new ModalBuilder().setCustomId(MODAL_PREFIX + step.id).setTitle(`Intake — ${step.label}`);
  for (const f of step.fields) {
    const label = new LabelBuilder().setLabel(f.label);
    const current = String(answers[f.id] ?? "");
    if (f.type === "select" || f.type === "multiselect") {
      const chosen = new Set(f.type === "multiselect" ? current.split(", ") : [current]);
      const select = new StringSelectMenuBuilder()
        .setCustomId(f.id)
        .setPlaceholder(f.type === "multiselect" ? "Pick any that fit" : "Pick one")
        .setRequired(f.required)
        .setMinValues(f.required ? 1 : 0)
        .setMaxValues(f.type === "multiselect" ? f.options.length : 1)
        .addOptions(f.options.map((o) => ({ label: o, value: o, default: chosen.has(o) })));
      label.setStringSelectMenuComponent(select);
    } else {
      const input = new TextInputBuilder()
        .setCustomId(f.id)
        .setStyle(f.type === "paragraph" ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(f.required)
        .setMaxLength(f.max ?? 1000);
      if (f.placeholder) input.setPlaceholder(f.placeholder);
      if (current) input.setValue(current.slice(0, f.max ?? 1000));
      label.setTextInputComponent(input);
    }
    modal.addLabelComponents(label);
  }
  return modal;
}

function sectionPayload(step) {
  const body = step.articles.map(([title, text]) => `**${title}**\n${text}`).join("\n\n");
  return {
    content: `**${step.title}**\n\n${body}\n\nAgree by entering your initials.`,
    embeds: [],
    components: rows([
      new ButtonBuilder().setCustomId(AGREE_PREFIX + step.id).setLabel("I agree — initial").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(HUB_ID).setLabel("Back to intake").setStyle(ButtonStyle.Secondary)
    ])
  };
}

function reviewPayload() {
  return {
    content: `**Final agreement**\n\n> ${intake.spec.finalAgreement}\n\nSubmitting sends your intake to the Council.`,
    embeds: [],
    components: rows([
      new ButtonBuilder().setCustomId(SUBMIT_ID).setLabel("I agree — submit").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(HUB_ID).setLabel("Back to intake").setStyle(ButtonStyle.Secondary)
    ])
  };
}

// Main-menu "Intake" click.
function start(interaction) {
  // Once submitted, intake is closed: no redo.
  const latest = intake.getLatest(interaction.user.id);
  if (latest) return interaction.update(submittedPayload(latest));
  const draft = intake.getDraft(interaction.user.id);
  return interaction.update(hubPayload(draft ?? intake.ensureDraft(interaction.user.id)));
}

const isIntakeComponent = (id) => id.startsWith(PREFIX);

async function handleButton(interaction) {
  const id = interaction.customId;
  const userId = interaction.user.id;

  // A member can only ever view their own intake here.
  if (id === VIEW_ID) return intake.replyWithIntake(interaction, interaction.user);

  // Buttons on an old intake message can't reopen a submitted intake.
  const latest = intake.getLatest(userId);
  if (latest) return interaction.update(submittedPayload(latest));

  if (id.startsWith(STEP_PREFIX)) {
    const step = findStep(id.slice(STEP_PREFIX.length));
    if (!step) return interaction.update(hubPayload(intake.ensureDraft(userId)));
    if (intake.isAgreementStep(step)) return interaction.update(sectionPayload(step));
    return interaction.showModal(buildModal(step, intake.ensureDraft(userId).answers));
  }

  if (id.startsWith(AGREE_PREFIX)) {
    const step = findStep(id.slice(AGREE_PREFIX.length));
    if (!step) return interaction.update(hubPayload(intake.ensureDraft(userId)));
    return interaction.showModal(buildModal(step, intake.ensureDraft(userId).answers));
  }

  if (id === HUB_ID) return interaction.update(hubPayload(intake.ensureDraft(userId)));

  if (id === REVIEW_ID) {
    const draft = intake.ensureDraft(userId);
    if (!intake.allComplete(draft.answers)) return interaction.update(hubPayload(draft, "⚠️ Some steps still need answers."));
    return interaction.update(reviewPayload());
  }

  if (id === SUBMIT_ID) {
    const draft = intake.getDraft(userId);
    if (!draft) {
      const latest = intake.getLatest(userId);
      return interaction.update(latest ? submittedPayload(latest) : hubPayload(intake.ensureDraft(userId)));
    }
    if (!intake.allComplete(draft.answers)) return interaction.update(hubPayload(draft, "⚠️ Some steps still need answers."));

    const row = intake.submitDraft(draft);
    // Ack before the Council post (see memory: ccn-bot-ack-before-network-io).
    await interaction.update({
      content: "✅ **Intake submitted.** The Council has it, and your vetting checklist now shows it done. Check progress any time with `/m` → Status.",
      embeds: [],
      components: []
    });
    await intake.postToCouncil(interaction.client, interaction.user, row).catch((err) => console.error("Intake: Council post failed:", err));
  }
}

function handleModalSubmit(interaction) {
  // A form left open from before submitting can't start a new draft.
  const latest = intake.getLatest(interaction.user.id);
  if (latest) return interaction.update(submittedPayload(latest));

  const step = findStep(interaction.customId.slice(MODAL_PREFIX.length));
  const draft = intake.ensureDraft(interaction.user.id);
  if (!step) return interaction.update(hubPayload(draft));

  const patch = {};
  const problems = [];
  for (const f of step.fields) {
    if (f.type === "select" || f.type === "multiselect") {
      patch[f.id] = interaction.fields.getStringSelectValues(f.id).join(", ");
      continue;
    }
    const value = interaction.fields.getTextInputValue(f.id).trim();
    if (f.type === "date" && value && !intake.validDate(value)) {
      problems.push(`"${value}" isn't a date like 04/25/1995 — ${f.label} wasn't saved.`);
      continue;
    }
    patch[f.id] = f.type === "initials" ? value.toUpperCase() : value;
  }
  if (intake.isAgreementStep(step) && String(patch[step.fields[0].id] ?? "").trim()) patch[intake.agreeKey(step)] = intake.AGREED;

  intake.saveAnswers(draft, patch);
  const notice = problems.length ? `⚠️ ${problems.join("\n⚠️ ")}` : `Saved **${step.title ?? step.label}**.`;
  return interaction.update(hubPayload(draft, notice));
}

module.exports = { MODAL_PREFIX, VIEW_ID, start, isIntakeComponent, handleButton, handleModalSubmit };
