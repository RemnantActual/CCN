const { ModalBuilder, ActionRowBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder, AttachmentBuilder } = require("discord.js");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const config = require("../../../config");
const { lowerChild } = require("../../priority");

const MODAL_ID = "ab:osint-username:modal";

// maigret (https://github.com/soxoj/maigret) is a Python CLI, installed via
// `pip install maigret` — not an npm dependency. MAIGRET_PYTHON lets the pm2
// process point at a specific interpreter if `python` on its PATH differs.
const PYTHON = process.env.MAIGRET_PYTHON || "python";
const TOP_SITES = 500; // maigret's own default; -a (all ~3000) takes far too long for an interaction
const RUN_TIMEOUT_MS = 10 * 60 * 1000; // stays under the 15-minute interaction token lifetime
// Usernames only — and never a leading "-", so input can't be read as a maigret flag.
const USERNAME_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,63}$/;

// One search at a time: each run fires ~500 outbound requests from this
// machine, and parallel runs just trip more sites' bot protection.
let running = false;

function showModal(interaction) {
  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle("OSINT: Username Search")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("username")
            .setLabel("Username (searched across ~500 sites)")
            .setStyle(TextInputStyle.Short)
            .setMaxLength(64)
            .setRequired(true)
        )
      )
  );
}

function runMaigret(username, outDir) {
  return new Promise((resolve) => {
    const args = [
      "-m", "maigret", username,
      "--top-sites", String(TOP_SITES),
      "--timeout", "15",
      "--no-progressbar", "--no-color", "--no-autoupdate",
      "-J", "simple", "-H",
      "--folderoutput", outDir
    ];
    // No shell — args go straight to the process, so the username is never shell-parsed.
    const child = spawn(PYTHON, args, { windowsHide: true });
    lowerChild(child);
    let stderr = "";
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
    child.stdout.on("data", () => {}); // drain so the pipe never fills and stalls the child
    const timer = setTimeout(() => child.kill(), RUN_TIMEOUT_MS);
    child.on("error", (err) => { clearTimeout(timer); resolve({ ok: false, error: err.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, error: code === 0 ? null : `exit ${code}: ${stderr.trim().slice(-500)}` }); });
  });
}

function readFound(outDir, username) {
  const file = path.join(outDir, `report_${username}_simple.json`);
  if (!fs.existsSync(file)) return null;
  const report = JSON.parse(fs.readFileSync(file, "utf8"));
  return Object.entries(report)
    .filter(([, r]) => r?.status?.status === "Claimed")
    .map(([site, r]) => ({ site, url: r.url_user, rank: r.rank ?? Infinity }))
    .sort((a, b) => a.rank - b.rank);
}

async function reportToAdminAlerts(interaction, username, foundCount) {
  const alertChannel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  if (alertChannel) {
    await alertChannel
      .send({ content: `🔎 OSINT username search for \`${username}\` run by ${interaction.user} — ${foundCount ?? "no"} accounts found.`, allowedMentions: { parse: [] } })
      .catch(() => {});
  }
}

async function handleModalSubmit(interaction) {
  const username = interaction.fields.getTextInputValue("username").trim();

  if (!USERNAME_RE.test(username)) {
    return interaction.update({ content: "That doesn't look like a username — letters, numbers, `_`, `.` and `-` only, and it can't start with `-`.", components: [] });
  }
  if (running) {
    return interaction.update({ content: "Another OSINT search is already running — try again once it finishes.", components: [] });
  }

  running = true;
  // Ack before the long-running search and any network I/O (see memory:
  // ccn-bot-ack-before-network-io).
  await interaction.update({ content: `Searching ~${TOP_SITES} sites for \`${username}\`... this usually takes 1–3 minutes.`, components: [] });

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccn-maigret-"));
  try {
    const result = await runMaigret(username, outDir);
    const found = result.ok ? readFound(outDir, username) : null;

    console.log(`OSINT username search by ${interaction.user.tag} for "${username}": ${found ? `${found.length} found` : `failed (${result.error})`}`);
    await reportToAdminAlerts(interaction, username, found?.length);

    if (!found) {
      return interaction.editReply({ content: `Search for \`${username}\` failed. ${result.error ? `\`${result.error.slice(0, 300)}\`` : ""}\nIs maigret installed? (\`pip install maigret\`)` });
    }

    let description = "";
    let shown = 0;
    for (const { site, url } of found) {
      const line = `• [${site}](${url})\n`;
      if (description.length + line.length > 3900) break;
      description += line;
      shown++;
    }

    const embed = new EmbedBuilder()
      .setTitle(`OSINT: \`${username}\` — ${found.length} account${found.length === 1 ? "" : "s"} found`)
      .setDescription(description || "No accounts found on the checked sites.")
      .setFooter({ text: `Checked top ${TOP_SITES} sites via maigret${shown < found.length ? ` · ${found.length - shown} more in the attached report` : ""} · matches are by username only, not confirmed identity` })
      .setColor(0x5865f2);

    const htmlPath = path.join(outDir, `report_${username}_plain.html`);
    const files = fs.existsSync(htmlPath) && fs.statSync(htmlPath).size < 24 * 1024 * 1024
      ? [new AttachmentBuilder(htmlPath, { name: `osint_${username}.html` })]
      : [];

    await interaction.editReply({ content: "", embeds: [embed], files });
  } finally {
    running = false;
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

module.exports = { MODAL_ID, showModal, handleModalSubmit };
