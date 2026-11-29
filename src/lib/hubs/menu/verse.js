const { EmbedBuilder } = require("discord.js");
const { randomInt } = require("crypto");
const VERSES = require("../../verses.json");
const { isPublic, deliver } = require("./deliver");

// Random well-known Bible verse, World English Bible (public domain). The
// references are hand-picked; the text in verses.json was pulled verbatim
// from bible-api.com once rather than typed by hand, so it's exact. No live
// fetch at click time. Ephemeral by default (replaces the launcher message);
// /m's `public` option posts it to the channel instead (see deliver.js).

function buildEmbed(v) {
  return new EmbedBuilder()
    .setColor(0xc9a227)
    .setTitle(v.ref)
    .setDescription(v.text)
    .setFooter({ text: "World English Bible" });
}

// Entry point for a main-menu "Bible Verse" click.
async function start(interaction) {
  const verse = VERSES[randomInt(VERSES.length)];
  const publicPost = isPublic(interaction);
  if (!publicPost) return interaction.update({ content: "", embeds: [buildEmbed(verse)], components: [] });
  await interaction.update({ content: "Posting...", components: [] });
  return deliver(interaction, { embeds: [buildEmbed(verse)] }, true);
}

module.exports = { start, buildEmbed };
