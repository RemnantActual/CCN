const {
  SlashCommandBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} = require("discord.js");
const db = require("../db/db");
const { ronRunEmbed, ronHistoryEmbed, ronLeaderboardEmbed, ronStatsEmbed } = require("../lib/embeds");
const { setState, getState, clearState } = require("../lib/hubs/pendingState");

// Standalone command, same tier as /games -- /ron opens on a
// Log/View choice, then branches into either the log wizard (mission select
// -> grade buttons -> details modal, threaded through pendingState.js the
// same way warn.js's select->modal flow does) or a one-shot view render (no
// state needed there -- it's a single fetch-and-display step). No lib/hubs
// module warranted for either branch.

const MAIN_PREFIX = "ron:main:";
const VIEW_PREFIX = "ron:view:";
const MISSION_SELECT_ID = "ron:mission";
const GRADE_PREFIX = "ron:grade:";
const MODAL_ID = "ron:modal";

const HISTORY_LIMIT = 10;

// Lower rank = better grade, so the leaderboard's "best run" comparison is a
// plain numeric min rather than a string comparison that happens to work.
const GRADE_RANK = { S: 0, "A+": 1, A: 2, B: 3, C: 4, D: 5, F: 6 };

// The 18 canonical Ready or Not (1.0 base game) missions, plus a
// Custom/Other fallback for anything outside that list (community maps,
// future DLC, etc.) -- 19 total, under the select menu's 25-option cap.
const MISSIONS = [
  "Thank You, Come Again (4U Gas Station)",
  "23 Megabytes A Second (San Uriel Condominiums)",
  "Twisted Nerve (213 Park Homes)",
  "The Spider (Brixley Talent Time)",
  "A Lethal Obsession (Sullivan's Slope)",
  "Ides of March (Brisa Cove)",
  "Sinuous Trail (Mindjot Datacenter)",
  "Ends Of The Earth (Kawayu Beach)",
  "Greased Palms (Los Suenos Postal Service)",
  "Valley Of The Dolls (Voll Health House)",
  "Elephant (Watt Community College)",
  "Rust Belt (Costa Ving Border Reserve)",
  "Sins Of The Father (Clemente Hotel)",
  "Neon Tomb (Neon Nightclub)",
  "Buy Cheap, Buy Twice (Caesar's Cars Club)",
  "Carriers Of The Vine (Cherryessa Farm)",
  "Relapse (Coastal Grove Medical Center)",
  "Hide And Seek (Port Hokan)"
];

const GRADES = ["S", "A+", "A", "B", "C", "D", "F"];

function mainComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(MAIN_PREFIX + "log").setLabel("📝 Log a Run").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(MAIN_PREFIX + "view").setLabel("📊 View Runs").setStyle(ButtonStyle.Primary)
    )
  ];
}

function viewChoiceComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(VIEW_PREFIX + "history").setLabel("🕒 Recent History").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(VIEW_PREFIX + "leaderboard").setLabel("🏆 Leaderboard").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(VIEW_PREFIX + "mystats").setLabel("👤 My Stats").setStyle(ButtonStyle.Secondary)
    )
  ];
}

// Effective mission display name -- the dropdown value for everything except
// the Custom/Other fallback, whose real name lives in mission_other instead.
function missionLabelFor(run) {
  return run.mission === "other" ? run.mission_other || "Custom/Other" : run.mission;
}

function fetchRecentRuns() {
  return db.prepare("SELECT * FROM ron_runs ORDER BY created_at DESC, id DESC LIMIT ?").all(HISTORY_LIMIT);
}

// One entry per distinct mission that has at least one logged run -- "best"
// is the lowest GRADE_RANK, tie-broken by the fastest time_seconds. Done in
// JS over a full table scan (no window functions) since ron_runs is tiny and
// every other hub module in this bot processes rows in JS rather than SQL.
function fetchLeaderboard() {
  const bestByMission = new Map();
  for (const run of db.prepare("SELECT * FROM ron_runs").all()) {
    const label = missionLabelFor(run);
    const current = bestByMission.get(label);
    const isBetter =
      !current || GRADE_RANK[run.grade] < GRADE_RANK[current.grade] || (GRADE_RANK[run.grade] === GRADE_RANK[current.grade] && run.time_seconds < current.time_seconds);
    if (isBetter) bestByMission.set(label, run);
  }
  return [...bestByMission.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function fetchUserRuns(discordId) {
  return db.prepare("SELECT * FROM ron_runs WHERE submitted_by_id = ? ORDER BY created_at DESC, id DESC").all(discordId);
}

function missionComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(MISSION_SELECT_ID)
        .setPlaceholder("Mission...")
        .addOptions(...MISSIONS.map((name) => ({ label: name, value: name })), { label: "Custom/Other", value: "other" })
    )
  ];
}

function gradeComponents() {
  // Plain Secondary for every grade -- Discord's 5 button styles don't map
  // cleanly onto 7 letter grades, and GRADE_META in embeds.js already
  // carries the color/emoji semantics for the final result. 7 grades exceed
  // the 5-buttons-per-row cap, so they're chunked across rows.
  const buttons = GRADES.map((g) => new ButtonBuilder().setCustomId(GRADE_PREFIX + g).setLabel(g).setStyle(ButtonStyle.Secondary));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  return rows;
}

module.exports = {
  data: new SlashCommandBuilder().setName("ron").setDescription("Log a Ready or Not mission run, or view runs logged so far"),

  async execute(interaction) {
    await interaction.reply({ content: "What would you like to do?", components: mainComponents(), flags: MessageFlags.Ephemeral });
  },

  MAIN_PREFIX,
  VIEW_PREFIX,
  MISSION_SELECT_ID,
  GRADE_PREFIX,
  MODAL_ID,

  async handleMainButton(interaction) {
    const key = interaction.customId.slice(MAIN_PREFIX.length);
    // "Back to menu" (see lib/hubs/backButton.js).
    if (key === "back") return interaction.update({ content: "What would you like to do?", embeds: [], components: mainComponents() });
    if (key === "log") {
      return interaction.update({ content: "Which mission did you run?", components: missionComponents() });
    }
    if (key === "view") {
      return interaction.update({ content: "What do you want to see?", components: viewChoiceComponents() });
    }
  },

  async handleViewButton(interaction) {
    const key = interaction.customId.slice(VIEW_PREFIX.length);

    // Each branch's DB read is synchronous and happens before the ack below
    // (the interaction.update call), same "sync DB before ack" allowance as
    // every insert-then-reply flow elsewhere in this bot (see warn.js) --
    // there's no further network I/O after it either.
    if (key === "history") {
      return interaction.update({ content: null, embeds: [ronHistoryEmbed(fetchRecentRuns())], components: [] });
    }
    if (key === "leaderboard") {
      return interaction.update({ content: null, embeds: [ronLeaderboardEmbed(fetchLeaderboard())], components: [] });
    }
    if (key === "mystats") {
      return interaction.update({ content: null, embeds: [ronStatsEmbed(interaction.user, fetchUserRuns(interaction.user.id))], components: [] });
    }
  },

  async handleMissionSelect(interaction) {
    setState(interaction.message.id, { mission: interaction.values[0] });
    return interaction.update({ content: "What grade did you get?", components: gradeComponents() });
  },

  async handleGradeButton(interaction) {
    const { mission } = getState(interaction.message.id);
    if (!mission) {
      return interaction.update({ content: "Something went wrong — start over with `/ron`.", components: [] });
    }
    const grade = interaction.customId.slice(GRADE_PREFIX.length);
    setState(interaction.message.id, { grade });

    const fields = [
      new TextInputBuilder().setCustomId("squad").setLabel("Squad").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true),
      new TextInputBuilder().setCustomId("time").setLabel("Time (M:SS)").setStyle(TextInputStyle.Short).setPlaceholder("5:32").setMaxLength(10).setRequired(true),
      new TextInputBuilder().setCustomId("roster").setLabel("Roster (names/mentions)").setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true),
      new TextInputBuilder()
        .setCustomId("difficulty")
        .setLabel("Difficulty/Modifiers")
        .setStyle(TextInputStyle.Short)
        .setMaxLength(100)
        .setRequired(false)
    ];
    // Only ask for the mission name when it wasn't in the dropdown -- a
    // required field can't be added conditionally after the fact, so this
    // branches the whole modal shape instead (still within the 5-field cap).
    if (mission === "other") {
      fields.push(new TextInputBuilder().setCustomId("mission_other").setLabel("Mission name").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true));
    }

    // showModal() must be the interaction's one and only direct response --
    // same as warn.js's handleUserSelect, no prior ack call.
    return interaction.showModal(
      new ModalBuilder()
        .setCustomId(MODAL_ID)
        .setTitle("Log Ready or Not Run")
        .addComponents(...fields.map((field) => new ActionRowBuilder().addComponents(field)))
    );
  },

  async handleModalSubmit(interaction) {
    const { mission, grade } = getState(interaction.message.id);
    clearState(interaction.message.id);
    if (!mission || !grade) {
      return interaction.update({ content: "Something went wrong — start over with `/ron`.", components: [] });
    }

    const squad = interaction.fields.getTextInputValue("squad").trim();
    const timeRaw = interaction.fields.getTextInputValue("time").trim();
    const roster = interaction.fields.getTextInputValue("roster").trim();
    const difficulty = interaction.fields.getTextInputValue("difficulty").trim() || "Normal";
    const missionOther = mission === "other" ? interaction.fields.getTextInputValue("mission_other").trim() : null;

    const timeMatch = timeRaw.match(/^(\d+):([0-5]\d)$/);
    if (!timeMatch) {
      return interaction.update({ content: 'Time must be in M:SS format (e.g. "5:32") — start over with `/ron`.', components: [] });
    }
    const timeSeconds = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);

    // Synchronous better-sqlite3 call -- fine before the ack below, same as
    // every other insert-then-reply flow in this bot (see warn.js).
    const info = db
      .prepare(
        `INSERT INTO ron_runs (squad, mission, mission_other, grade, time_seconds, roster, difficulty, submitted_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(squad, mission, missionOther, grade, timeSeconds, roster, difficulty, interaction.user.id);
    const run = db.prepare("SELECT * FROM ron_runs WHERE id = ?").get(info.lastInsertRowid);

    // Ack + result in one update -- no further network I/O happens after
    // this, so there's no ack-before-IO ordering concern here (see memory:
    // ccn-bot-ack-before-network-io).
    return interaction.update({ content: "Run logged!", embeds: [ronRunEmbed(run)], components: [] });
  }
};
