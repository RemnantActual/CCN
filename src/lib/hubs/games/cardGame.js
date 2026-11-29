const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require("discord.js");
const db = require("../../../db/db");
const { BLACK_CARDS } = require("../../blackCards");
const { sampleWithoutReplacement } = require("../../random");
const { gameRoundEmbed, gameVotingEmbed, gameRevealEmbed, gameFinalEmbed } = require("../../embeds");
const cardBank = require("./cardBank");

const TARGET_SCORE = 7;
const SUBMIT_SECONDS = 90;
const VOTE_SECONDS = 60;

const SUBMIT_BUTTON_ID = "game:submit:"; // + gameId
const SUBMIT_WRITE_ID = "game:submit:write:"; // + gameId
const SUBMIT_SELECT_ID = "game:submit:select:"; // + gameId
const SUBMIT_MODAL_ID = "game:submit:modal:"; // + gameId
const VOTE_BUTTON_ID = "game:vote:"; // + gameId
const VOTE_SELECT_ID = "game:vote:select:"; // + gameId

// Duplicated from lobby.js on purpose, not imported: lobby.js already
// requires this file for startRound(), so importing lobby.js back here would
// create a circular require. It's just a literal string prefix, not logic.
const CANCEL_BUTTON_ID = "game:cancel:";

function cancelButton(gameId) {
  return new ButtonBuilder().setCustomId(CANCEL_BUTTON_ID + gameId).setLabel("Cancel").setStyle(ButtonStyle.Danger);
}

function roundSubmissions(gameId, roundNumber) {
  return db
    .prepare("SELECT * FROM game_submissions WHERE game_id = ? AND round_number = ? ORDER BY id ASC")
    .all(gameId, roundNumber);
}

async function fetchThreadAndMessage(client, game) {
  const thread = await client.channels.fetch(game.thread_id).catch(() => null);
  if (!thread || !game.message_id) return { thread, message: null };
  const message = await thread.messages.fetch(game.message_id).catch(() => null);
  return { thread, message };
}

// Deletes whatever message game.message_id currently points at -- called at
// the moment a phase is left, before the next phase's message is posted, so
// a finished game's thread only shows round results (reveals) and the final
// scoreboard, not the live progress messages (submission counts, anonymized
// voting lists) that led up to them. Exported for lobby.js to reuse for the
// lobby->round-1 and cancel transitions.
async function deleteCurrentMessage(client, game) {
  const { message } = await fetchThreadAndMessage(client, game);
  if (message) await message.delete().catch(() => {});
}

// ---------- round start ----------

async function startRound(client, gameId, roundNumber) {
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  if (!game) return;

  const usedPrompts = JSON.parse(game.used_prompts || "[]");
  let pool = BLACK_CARDS.filter((p) => !usedPrompts.includes(p));
  if (pool.length === 0) pool = BLACK_CARDS; // exhausted -- allow repeats rather than getting stuck
  const [prompt] = sampleWithoutReplacement(pool, 1);

  db.prepare(
    `UPDATE games SET round_number = ?, prompt_text = ?, used_prompts = ?, status = 'submitting',
     phase_deadline_at = datetime('now', '+${SUBMIT_SECONDS} seconds'), updated_at = datetime('now') WHERE id = ?`
  ).run(roundNumber, prompt, JSON.stringify([...usedPrompts, prompt]), gameId);

  const updated = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const playerIds = JSON.parse(updated.player_ids || "[]");

  const thread = await client.channels.fetch(updated.thread_id).catch(() => null);
  if (!thread) return;

  const components = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(SUBMIT_BUTTON_ID + gameId).setLabel("✍️ Submit Answer").setStyle(ButtonStyle.Primary),
      cancelButton(gameId)
    )
  ];

  const message = await thread.send({ embeds: [gameRoundEmbed(updated, 0, playerIds.length)], components }).catch(() => null);
  if (message) db.prepare("UPDATE games SET message_id = ? WHERE id = ?").run(message.id, gameId);
}

// ---------- submission ----------

function alreadySubmitted(gameId, roundNumber, playerId) {
  return Boolean(
    db.prepare("SELECT 1 FROM game_submissions WHERE game_id = ? AND round_number = ? AND player_id = ?").get(gameId, roundNumber, playerId)
  );
}

function buildAnswerModal(gameId) {
  return new ModalBuilder()
    .setCustomId(SUBMIT_MODAL_ID + gameId)
    .setTitle("Your Answer")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("answer").setLabel("Fill in the blank").setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true)
      )
    );
}

// Shared eligibility check for every submit-flow entry point (button, write
// button, modal submit, card select) -- each is re-checked independently
// since real time passes between steps (someone can take a while filling in
// a modal), and the round may have already auto-advanced by then.
function checkSubmitEligible(game, playerId) {
  if (!game) return "This game no longer exists.";
  if (game.status !== "submitting") return "Submissions for this round have closed.";
  const playerIds = JSON.parse(game.player_ids || "[]");
  if (!playerIds.includes(playerId)) return "You're not a player in this game.";
  if (alreadySubmitted(game.id, game.round_number, playerId)) return "You've already submitted an answer this round.";
  return null;
}

async function handleSubmitButton(interaction) {
  const gameId = interaction.customId.slice(SUBMIT_BUTTON_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const error = checkSubmitEligible(game, interaction.user.id);
  if (error) return interaction.reply({ content: error, flags: MessageFlags.Ephemeral });

  const cards = cardBank.sampleCardsForOffer(5);
  if (cards.length === 0) {
    return interaction.showModal(buildAnswerModal(gameId));
  }

  return interaction.reply({
    content: "Write your own answer, or pick one of these classics instead:",
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(SUBMIT_SELECT_ID + gameId)
          .setPlaceholder("...or pick a classic card")
          .addOptions(cards.map((c) => ({ label: c.answer_text.slice(0, 100), value: String(c.id) })))
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(SUBMIT_WRITE_ID + gameId).setLabel("✍️ Write your own").setStyle(ButtonStyle.Secondary)
      )
    ],
    flags: MessageFlags.Ephemeral
  });
}

async function handleSubmitWriteButton(interaction) {
  const gameId = interaction.customId.slice(SUBMIT_WRITE_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const error = checkSubmitEligible(game, interaction.user.id);
  if (error) return interaction.update({ content: error, components: [] });

  return interaction.showModal(buildAnswerModal(gameId));
}

async function recordSubmission(interaction, gameId, answerText, permaCardId) {
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  db.prepare(
    "INSERT INTO game_submissions (game_id, round_number, player_id, answer_text, perma_card_id) VALUES (?, ?, ?, ?, ?)"
  ).run(gameId, game.round_number, interaction.user.id, answerText, permaCardId);
  if (permaCardId) cardBank.bumpTimesUsed(permaCardId);
  await checkAdvanceFromSubmitting(interaction.client, gameId);
}

async function handleSubmitModalSubmit(interaction) {
  const gameId = interaction.customId.slice(SUBMIT_MODAL_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const error = checkSubmitEligible(game, interaction.user.id);
  if (error) return interaction.reply({ content: error, flags: MessageFlags.Ephemeral });

  const answerText = interaction.fields.getTextInputValue("answer").trim();
  if (!answerText) return interaction.reply({ content: "Answer can't be empty.", flags: MessageFlags.Ephemeral });

  await interaction.reply({ content: "Answer submitted!", flags: MessageFlags.Ephemeral });
  await recordSubmission(interaction, gameId, answerText, null);
}

async function handleSubmitSelect(interaction) {
  const gameId = interaction.customId.slice(SUBMIT_SELECT_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const error = checkSubmitEligible(game, interaction.user.id);
  if (error) return interaction.update({ content: error, components: [] });

  const card = db.prepare("SELECT * FROM game_cards WHERE id = ?").get(interaction.values[0]);
  if (!card) return interaction.update({ content: "That card is no longer available — try again.", components: [] });

  await interaction.update({ content: "Answer submitted!", components: [] });
  await recordSubmission(interaction, gameId, card.answer_text, card.id);
}

async function checkAdvanceFromSubmitting(client, gameId) {
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  if (!game || game.status !== "submitting") return;

  const playerIds = JSON.parse(game.player_ids || "[]");
  const submissions = roundSubmissions(gameId, game.round_number);

  if (submissions.length >= playerIds.length) {
    await advanceToVoting(client, gameId);
    return;
  }

  const { message } = await fetchThreadAndMessage(client, game);
  if (message) await message.edit({ embeds: [gameRoundEmbed(game, submissions.length, playerIds.length)] }).catch(() => {});
}

// ---------- voting ----------

// Atomic guard: the UPDATE only applies if status is still 'submitting', and
// .changes tells us whether it actually did -- better-sqlite3 is synchronous
// so nothing can interleave between this statement and the check, making this
// safe against a sweep tick and a last-submitter's early-advance both firing.
function tryFlipStatus(gameId, fromStatus, toStatus) {
  const result = db.prepare("UPDATE games SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = ?").run(toStatus, gameId, fromStatus);
  return result.changes === 1;
}

// Posts a short standalone note replacing the submitting message when a
// round is decided without a real vote (0 or 1 submissions) -- treated the
// same as a reveal message going forward (kept, never deleted), so the
// thread doesn't have a round silently vanish with no explanation.
async function postRoundResultNote(client, game, content) {
  const thread = await client.channels.fetch(game.thread_id).catch(() => null);
  if (!thread) return;
  const message = await thread.send(content).catch(() => null);
  if (message) db.prepare("UPDATE games SET message_id = ? WHERE id = ?").run(message.id, game.id);
}

async function advanceToVoting(client, gameId) {
  if (!tryFlipStatus(gameId, "submitting", "voting")) return; // already advanced elsewhere

  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  await deleteCurrentMessage(client, game);

  const submissions = roundSubmissions(gameId, game.round_number);

  if (submissions.length === 0) {
    await postRoundResultNote(client, game, `⏭️ Round ${game.round_number} — no one submitted. Skipping.`);
    await nextRoundOrEnd(client, gameId);
    return;
  }
  if (submissions.length === 1) {
    awardPoints(gameId, [submissions[0].player_id]);
    await postRoundResultNote(
      client,
      game,
      `🏆 Round ${game.round_number} — <@${submissions[0].player_id}> was the only one who submitted and auto-wins the round!\n> ${submissions[0].answer_text}`
    );
    await nextRoundOrEnd(client, gameId);
    return;
  }

  db.prepare(`UPDATE games SET phase_deadline_at = datetime('now', '+${VOTE_SECONDS} seconds'), updated_at = datetime('now') WHERE id = ?`).run(gameId);
  const updated = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const playerIds = JSON.parse(updated.player_ids || "[]");

  const thread = await client.channels.fetch(updated.thread_id).catch(() => null);
  if (!thread) return;

  const components = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(VOTE_BUTTON_ID + gameId).setLabel("🗳️ Vote").setStyle(ButtonStyle.Primary),
      cancelButton(gameId)
    )
  ];
  const message = await thread.send({ embeds: [gameVotingEmbed(updated, submissions, 0, playerIds.length)], components }).catch(() => null);
  if (message) db.prepare("UPDATE games SET message_id = ? WHERE id = ?").run(message.id, gameId);
}

function votersFor(submissions) {
  const voters = new Set();
  for (const s of submissions) {
    for (const voterId of JSON.parse(s.votes || "[]")) voters.add(voterId);
  }
  return voters;
}

function alreadyVoted(submissions, playerId) {
  return votersFor(submissions).has(playerId);
}

async function handleVoteButton(interaction) {
  const gameId = interaction.customId.slice(VOTE_BUTTON_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  if (!game || game.status !== "voting") return interaction.reply({ content: "Voting for this round has closed.", flags: MessageFlags.Ephemeral });

  const playerIds = JSON.parse(game.player_ids || "[]");
  if (!playerIds.includes(interaction.user.id)) return interaction.reply({ content: "You're not a player in this game.", flags: MessageFlags.Ephemeral });

  const submissions = roundSubmissions(gameId, game.round_number);
  if (alreadyVoted(submissions, interaction.user.id)) return interaction.reply({ content: "You've already voted this round.", flags: MessageFlags.Ephemeral });

  const options = submissions
    .map((s, i) => ({ s, label: `Answer #${i + 1}` }))
    .filter(({ s }) => s.player_id !== interaction.user.id);

  if (options.length === 0) return interaction.reply({ content: "No one else submitted this round.", flags: MessageFlags.Ephemeral });

  return interaction.reply({
    content: "Vote for the funniest answer (you can't vote for your own):",
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(VOTE_SELECT_ID + gameId)
          .setPlaceholder("Pick your favorite...")
          .addOptions(options.map(({ s, label }) => ({ label, value: String(s.id) })))
      )
    ],
    flags: MessageFlags.Ephemeral
  });
}

async function handleVoteSelect(interaction) {
  const gameId = interaction.customId.slice(VOTE_SELECT_ID.length);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  if (!game || game.status !== "voting") return interaction.update({ content: "Voting for this round has closed.", components: [] });

  const playerIds = JSON.parse(game.player_ids || "[]");
  if (!playerIds.includes(interaction.user.id)) return interaction.update({ content: "You're not a player in this game.", components: [] });

  const submissions = roundSubmissions(gameId, game.round_number);
  if (alreadyVoted(submissions, interaction.user.id)) return interaction.update({ content: "You've already voted this round.", components: [] });

  const submissionId = interaction.values[0];
  const target = submissions.find((s) => String(s.id) === submissionId);
  if (!target || target.player_id === interaction.user.id) {
    return interaction.update({ content: "That's not a valid pick.", components: [] });
  }

  const votes = JSON.parse(target.votes || "[]");
  votes.push(interaction.user.id);
  db.prepare("UPDATE game_submissions SET votes = ? WHERE id = ?").run(JSON.stringify(votes), target.id);

  await interaction.update({ content: "Vote cast!", components: [] });
  await checkAdvanceFromVoting(interaction.client, gameId);
}

async function checkAdvanceFromVoting(client, gameId) {
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  if (!game || game.status !== "voting") return;

  const playerIds = JSON.parse(game.player_ids || "[]");
  const submissions = roundSubmissions(gameId, game.round_number);

  if (votersFor(submissions).size >= playerIds.length) {
    await advanceToReveal(client, gameId);
    return;
  }

  const { message } = await fetchThreadAndMessage(client, game);
  if (message) await message.edit({ embeds: [gameVotingEmbed(game, submissions, votersFor(submissions).size, playerIds.length)] }).catch(() => {});
}

// ---------- reveal / scoring ----------

function awardPoints(gameId, winnerPlayerIds) {
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const scores = JSON.parse(game.scores || "{}");
  for (const id of winnerPlayerIds) scores[id] = (scores[id] || 0) + 1;
  db.prepare("UPDATE games SET scores = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(scores), gameId);
}

async function advanceToReveal(client, gameId) {
  if (!tryFlipStatus(gameId, "voting", "reveal")) return; // already advanced elsewhere

  db.prepare("UPDATE games SET phase_deadline_at = NULL WHERE id = ?").run(gameId);
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  await deleteCurrentMessage(client, game);

  const submissions = roundSubmissions(gameId, game.round_number);

  const maxVotes = Math.max(0, ...submissions.map((s) => JSON.parse(s.votes || "[]").length));
  const winnerIds = maxVotes > 0 ? submissions.filter((s) => JSON.parse(s.votes || "[]").length === maxVotes).map((s) => s.player_id) : [];
  if (winnerIds.length > 0) awardPoints(gameId, winnerIds);

  const updated = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  const submissionsWithVotes = submissions.map((s) => ({ ...s, votes: JSON.parse(s.votes || "[]") }));

  const thread = await client.channels.fetch(updated.thread_id).catch(() => null);
  if (thread) {
    const components =
      submissions.length > 0
        ? [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`${cardBank.SAVE_BUTTON_ID}${gameId}:${game.round_number}`)
                .setLabel("⭐ Save a submission")
                .setStyle(ButtonStyle.Secondary)
            )
          ]
        : [];
    const message = await thread.send({ embeds: [gameRevealEmbed(updated, submissionsWithVotes, winnerIds)], components }).catch(() => null);
    if (message) db.prepare("UPDATE games SET message_id = ? WHERE id = ?").run(message.id, gameId);
  }

  await nextRoundOrEnd(client, gameId);
}

async function nextRoundOrEnd(client, gameId) {
  const game = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);
  if (!game || game.status === "cancelled" || game.status === "finished") return;

  const playerIds = JSON.parse(game.player_ids || "[]");
  const scores = JSON.parse(game.scores || "{}");
  const topScore = Math.max(0, ...playerIds.map((id) => scores[id] || 0));

  if (topScore >= game.target_score) {
    db.prepare("UPDATE games SET status = 'finished', phase_deadline_at = NULL, updated_at = datetime('now') WHERE id = ?").run(gameId);
    const finished = db.prepare("SELECT * FROM games WHERE id = ?").get(gameId);

    const thread = await client.channels.fetch(finished.thread_id).catch(() => null);
    if (thread) {
      await thread.send({ embeds: [gameFinalEmbed(finished)] }).catch(() => {});
      await thread.setArchived(true).catch(() => {});
      await thread.setLocked(true).catch(() => {});
    }
    return;
  }

  await startRound(client, gameId, game.round_number + 1);
}

// ---------- sweep (called from scheduler.js) ----------

async function runGameRoundSweep(client) {
  const due = db.prepare("SELECT * FROM games WHERE status IN ('submitting', 'voting') AND phase_deadline_at IS NOT NULL AND phase_deadline_at <= datetime('now')").all();

  for (const game of due) {
    try {
      if (game.status === "submitting") await advanceToVoting(client, game.id);
      else if (game.status === "voting") await advanceToReveal(client, game.id);
    } catch (err) {
      console.log(`Games: sweep failed to advance game ${game.id}: ${err.message}`);
    }
  }
}

module.exports = {
  TARGET_SCORE,
  SUBMIT_SECONDS,
  VOTE_SECONDS,
  SUBMIT_BUTTON_ID,
  SUBMIT_WRITE_ID,
  SUBMIT_SELECT_ID,
  SUBMIT_MODAL_ID,
  VOTE_BUTTON_ID,
  VOTE_SELECT_ID,
  deleteCurrentMessage,
  startRound,
  handleSubmitButton,
  handleSubmitWriteButton,
  handleSubmitModalSubmit,
  handleSubmitSelect,
  handleVoteButton,
  handleVoteSelect,
  runGameRoundSweep
};
