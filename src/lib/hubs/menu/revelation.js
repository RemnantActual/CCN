const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, AttachmentBuilder } = require("discord.js");
const { randomInt } = require("crypto");
const { DECK_META, SPREADS, draw, patterns } = require("../../tarot");
const { plainKeywords, cardField } = require("./tarot");
const VERSES = require("../../verses.json");
const { isPublic, deliver } = require("./deliver");

// "Revelation" mixes the two oracles: tarot cards, each from its own randomly
// picked deck (HEXCODE or AUDIT), plus one verse from the same curated verses.json as
// Bible Verse. Two depths, picked by button: Hint (1 card) or Full (3 cards,
// Past / Present / Future). Ephemeral by default, or public via /m's
// `public` option (see deliver.js).

const DEPTH_PREFIX = "mn:revelation:";

function depthComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(DEPTH_PREFIX + "hint").setLabel("Hint (1 card)").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(DEPTH_PREFIX + "full").setLabel("Full (3 cards)").setStyle(ButtonStyle.Primary)
    )
  ];
}

function randomDeck() {
  const deckKeys = Object.keys(DECK_META);
  return deckKeys[randomInt(deckKeys.length)];
}

function verseField() {
  const verse = VERSES[randomInt(VERSES.length)];
  return { name: verse.ref, value: verse.text };
}

const MIXED_COLOR = 0xc9a227;

// Traditional identity of a card regardless of deck ("NINE OF MIND" in AUDIT
// is "NINE OF SWORDS"), so a Full reading never shows the same card twice
// even when it comes up in both decks.
function tradName(card) {
  return card.trad || card.name;
}

// One card per position, each from its own random deck, no repeats by
// traditional name.
function drawMixed(count) {
  const picked = [];
  while (picked.length < count) {
    const deckKey = randomDeck();
    const [card] = draw(deckKey, 1);
    if (picked.some((p) => tradName(p.card) === tradName(card))) continue;
    picked.push({ deckKey, card });
  }
  return picked;
}

// AUDIT renames the suits (MIND = SWORDS, etc.), so patterns() would never
// see two "same suit" cards across decks -- feed it the traditional suit.
function withTradSuit(card) {
  if (card.arcana !== "minor" || !card.trad) return card;
  return { ...card, suit: card.trad.split(" OF ").pop() };
}

function baseEmbed(user, deckKeys, title) {
  const unique = [...new Set(deckKeys)];
  return new EmbedBuilder()
    .setColor(unique.length === 1 ? DECK_META[unique[0]].color : MIXED_COLOR)
    .setTitle(title)
    .setFooter({ text: `Revealed to ${user.username} · ${unique.map((k) => DECK_META[k].label).join(" + ")} · World English Bible · ▲ right side up / ▼ upside down` })
    .setTimestamp();
}

function buildHint(user) {
  const [{ deckKey, card }] = drawMixed(1);

  const arrow = card.reversed ? "▼" : "▲";
  const trad = card.trad && card.trad !== card.name ? ` (${card.trad})` : "";
  const cardLine = card.reversed
    ? `Upside down, this card reads ${plainKeywords(card.meaning)}.`
    : `This card reads ${plainKeywords(card.meaning)}.`;

  const embed = baseEmbed(user, [deckKey], "/// REVELATION — HINT")
    .addFields({ name: `${arrow} ${card.name}${trad} · ${DECK_META[deckKey].label}`, value: cardLine }, verseField())
    .setImage("attachment://card.jpg");

  return { embed, files: [new AttachmentBuilder(card.image, { name: "card.jpg" })] };
}

function buildFull(user) {
  const positions = SPREADS.ppf;
  const picked = drawMixed(3);
  const cards = picked.map((p) => p.card);

  const embed = baseEmbed(user, picked.map((p) => p.deckKey), "/// REVELATION — FULL").addFields(
    picked.map(({ deckKey, card }, i) => {
      const field = cardField(card, positions[i], i, deckKey);
      return { ...field, name: `${field.name} · ${DECK_META[deckKey].label}` };
    })
  );
  const notes = patterns(cards.map(withTradSuit));
  if (notes.length > 0) embed.addFields({ name: "Reading", value: notes.join("\n") });
  embed.addFields(verseField());

  const files = cards.map((c, i) => new AttachmentBuilder(c.image, { name: `${i + 1}-${positions[i].toLowerCase()}.jpg` }));
  return { embed, files };
}

// Entry point for a main-menu "Revelation" click -- asks for the depth.
function start(interaction) {
  return interaction.update({ content: "**Revelation** — how deep?", components: depthComponents() });
}

async function handleDepthButton(interaction) {
  const depth = interaction.customId.slice(DEPTH_PREFIX.length);
  const { embed, files } = depth === "full" ? buildFull(interaction.user) : buildHint(interaction.user);
  const publicPost = isPublic(interaction);
  // Ack before the image upload (see memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: "Revealing...", components: [] });
  await deliver(interaction, { embeds: [embed], files }, publicPost);
}

module.exports = { DEPTH_PREFIX, start, handleDepthButton, buildHint, buildFull, drawMixed, withTradSuit };
