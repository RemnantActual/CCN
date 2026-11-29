const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder, AttachmentBuilder } = require("discord.js");
const { DECK_META, SPREADS, draw, patterns } = require("../../tarot");
const { setState, getState, clearState } = require("../pendingState");
const { deliver } = require("./deliver");

// Two main-menu buttons ("Tarot: HEXCODE" / "Tarot: AUDIT") share this flow:
// deck button -> spread buttons -> modal with an optional question -> draw.
// The draw is ephemeral by default (replaces the launcher message), or
// public via /m's `public` option (see deliver.js).

const SPREAD_PREFIX = "mn:tarot:spread:";
const MODAL_ID = "mn:tarot:modal";

const SPREAD_LABELS = {
  ppf: "Past / Present / Future",
  soa: "Situation / Obstacle / Advice",
  mbs: "Mind / Body / Soul"
};

function spreadComponents() {
  return [
    new ActionRowBuilder().addComponents(
      Object.entries(SPREAD_LABELS).map(([key, label]) =>
        new ButtonBuilder().setCustomId(SPREAD_PREFIX + key).setLabel(label).setStyle(ButtonStyle.Primary)
      )
    )
  ];
}

// Entry point for a main-menu "Tarot: HEXCODE" / "Tarot: AUDIT" click.
async function start(interaction, deckKey) {
  setState(interaction.message.id, { deckKey });
  return interaction.update({ content: `**${DECK_META[deckKey].label}** — pick a spread:`, components: spreadComponents() });
}

function handleSpreadButton(interaction) {
  const spreadKey = interaction.customId.slice(SPREAD_PREFIX.length);
  setState(interaction.message.id, { spreadKey });

  return interaction.showModal(
    new ModalBuilder()
      .setCustomId(MODAL_ID)
      .setTitle("Tarot — ask the cards")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("question")
            .setLabel("Question (optional — leave blank for open)")
            .setStyle(TextInputStyle.Short)
            .setMaxLength(200)
            .setRequired(false)
        )
      )
  );
}

// Plain-English lead-in per position, so someone who's never touched tarot
// can read a draw without a guide.
const POSITION_PHRASE = {
  PAST: "Your past",
  PRESENT: "Right now",
  FUTURE: "Where it's heading",
  SITUATION: "The situation",
  OBSTACLE: "What's in the way",
  ADVICE: "The advice",
  MIND: "Your mind",
  BODY: "Your body",
  SOUL: "Your soul"
};

// "SURRENDER / NEW VIEW" -> "**surrender**, **new view**" (keywords can be
// nouns or adjectives, so they're listed, not slotted into a sentence)
function plainKeywords(meaning) {
  const parts = meaning.split("/").map((p) => `**${p.trim().toLowerCase()}**`);
  return parts.join(", ");
}

function cardField(card, position, i, deckKey) {
  const arrow = card.reversed ? "▼" : "▲";
  const trad = card.trad && card.trad !== card.name ? ` (${card.trad})` : "";
  const lead = POSITION_PHRASE[position] ?? position;
  const plain = card.reversed
    ? `${lead}: upside down, this card reads ${plainKeywords(card.meaning)}.`
    : `${lead}: this card reads ${plainKeywords(card.meaning)}.`;
  return {
    name: `${i + 1} · ${position} — ${arrow} ${card.name}${trad}`,
    value: plain
  };
}

function buildDraw(user, deckKey, spreadKey, question) {
  const meta = DECK_META[deckKey];
  const positions = SPREADS[spreadKey];
  const cards = draw(deckKey, 3);

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`/// DRAW — ${meta.label}`)
    .setDescription(question ? `*"${question}"*` : "*Open reading*")
    .addFields(cards.map((c, i) => cardField(c, positions[i], i, deckKey)))
    .setFooter({ text: `Drawn for ${user.username} · ▲ right side up = the card's normal meaning · ▼ upside down = that meaning is blocked, delayed or flipped` })
    .setTimestamp();

  const notes = patterns(cards);
  if (notes.length > 0) embed.addFields({ name: "Reading", value: notes.join("\n") });

  const files = cards.map((c, i) => new AttachmentBuilder(c.image, { name: `${i + 1}-${positions[i].toLowerCase()}.jpg` }));
  return { cards, embed, files };
}

async function handleModalSubmit(interaction) {
  const { deckKey, spreadKey, public: publicPost } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!deckKey || !spreadKey) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const question = interaction.fields.getTextInputValue("question").trim() || null;
  const { embed, files } = buildDraw(interaction.user, deckKey, spreadKey, question);

  // Ack before the image upload (see memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Drawing...", components: [] });
  await deliver(interaction, { embeds: [embed], files }, publicPost);
}

module.exports = { SPREAD_PREFIX, MODAL_ID, start, handleSpreadButton, handleModalSubmit, buildDraw, plainKeywords, cardField };
