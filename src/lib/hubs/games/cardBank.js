const { ActionRowBuilder, StringSelectMenuBuilder, MessageFlags } = require("discord.js");
const db = require("../../../db/db");
const { isTrustedFewPlus } = require("../../permissions");
const { sampleWithoutReplacement } = require("../../random");

// Long-lived "game:" ids, same reasoning as lobby.js/cardGame.js -- these
// buttons live on a round's reveal message indefinitely.
const SAVE_BUTTON_ID = "game:card:save:"; // + `${gameId}:${roundNumber}`
const SAVE_SELECT_ID = "game:card:save:select:"; // + `${gameId}:${roundNumber}`

function allCards() {
  return db.prepare("SELECT * FROM game_cards").all();
}

// Up to 5 random perma-cards to offer as a pick-instead-of-write option.
// Empty bank -> empty array, callers skip straight to the write-your-own modal.
function sampleCardsForOffer(n = 5) {
  return sampleWithoutReplacement(allCards(), n);
}

function bumpTimesUsed(cardId) {
  db.prepare("UPDATE game_cards SET times_used = times_used + 1 WHERE id = ?").run(cardId);
}

function saveCard({ answerText, savedById, sourceGameId, sourcePlayerId }) {
  return db
    .prepare(
      `INSERT INTO game_cards (answer_text, saved_by_id, source_game_id, source_player_id) VALUES (?, ?, ?, ?)`
    )
    .run(answerText, savedById, sourceGameId, sourcePlayerId);
}

// Shown as a button alongside a round's reveal embed (see cardGame.js). Any
// Trusted Few+ member can archive submissions from that round -- this is a
// curation action, not destructive, so it doesn't need Council-level gating
// the way e.g. Purge Channel does.
async function handleSaveButton(interaction) {
  if (!isTrustedFewPlus(interaction.member)) {
    return interaction.reply({ content: "Only Trusted Few+ can save cards to the permanent bank.", flags: MessageFlags.Ephemeral });
  }

  const [gameId, roundNumber] = interaction.customId.slice(SAVE_BUTTON_ID.length).split(":");
  const submissions = db
    .prepare("SELECT * FROM game_submissions WHERE game_id = ? AND round_number = ?")
    .all(gameId, roundNumber);

  if (submissions.length === 0) {
    return interaction.reply({ content: "No submissions found for that round.", flags: MessageFlags.Ephemeral });
  }

  return interaction.reply({
    content: "Pick any submissions from this round to save into the permanent card bank:",
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${SAVE_SELECT_ID}${gameId}:${roundNumber}`)
          .setPlaceholder("Submissions to save...")
          .setMinValues(1)
          .setMaxValues(submissions.length)
          .addOptions(submissions.map((s) => ({ label: s.answer_text.slice(0, 100), value: String(s.id) })))
      )
    ],
    flags: MessageFlags.Ephemeral
  });
}

async function handleSaveSelect(interaction) {
  if (!isTrustedFewPlus(interaction.member)) {
    return interaction.update({ content: "Only Trusted Few+ can save cards to the permanent bank.", components: [] });
  }

  const [gameId] = interaction.customId.slice(SAVE_SELECT_ID.length).split(":");
  const submissionIds = interaction.values;

  let saved = 0;
  for (const id of submissionIds) {
    const submission = db.prepare("SELECT * FROM game_submissions WHERE id = ?").get(id);
    if (!submission) continue;
    saveCard({
      answerText: submission.answer_text,
      savedById: interaction.user.id,
      sourceGameId: Number(gameId),
      sourcePlayerId: submission.player_id
    });
    saved++;
  }

  await interaction.update({ content: `Saved ${saved} card${saved === 1 ? "" : "s"} to the permanent bank.`, components: [] });
}

module.exports = {
  SAVE_BUTTON_ID,
  SAVE_SELECT_ID,
  allCards,
  sampleCardsForOffer,
  bumpTimesUsed,
  saveCard,
  handleSaveButton,
  handleSaveSelect
};
