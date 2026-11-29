const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder } = require("discord.js");

// Live lookup against the SCP Wiki (scp-wiki.wikidot.com) — unlike
// papers.json there's no snapshot, the wiki is scraped at click time. Wikidot
// has no API for page content, so everything below is best-effort HTML
// parsing; any piece that can't be found is just left off the embed rather
// than failing the whole lookup.

const MODAL_ID = "mn:scp:modal";
const WIKI = "https://scp-wiki.wikidot.com";
const FETCH_TIMEOUT_MS = 8000;

// Accepts "173", "SCP-173", "scp 173", "049", "173-J", "3000-EX", etc.
const INPUT_RE = /^(?:scp)?[\s-]*(\d{1,4})(?:-(j|ex|arc))?$/i;

// Item nicknames ("The Sculpture") live only on the series index pages, not
// the item page itself — cached per series so repeat lookups cost one fetch.
const SERIES_CACHE_MS = 6 * 60 * 60 * 1000;
const seriesCache = new Map();

function buildModal() {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle("SCP Lookup")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("number")
          .setLabel("SCP number (e.g. 173, 049, 3000-J)")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(20)
          .setRequired(true)
      )
    );
}

// Entry point for a main-menu "SCP Lookup" click — just opens the modal.
function start(interaction) {
  return interaction.showModal(buildModal());
}

// Returns { slug, label, number } or null. Numbers under 100 are zero-padded
// to three digits, matching the wiki's own page names (scp-049, scp-002).
function parseInput(raw) {
  const match = raw.trim().match(INPUT_RE);
  if (!match) return null;
  const number = Number(match[1]);
  const suffix = match[2] ? `-${match[2].toUpperCase()}` : "";
  const label = `SCP-${String(number).padStart(3, "0")}${suffix}`;
  return { slug: label.toLowerCase(), label, number, joke: Boolean(suffix) };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isNaN(n) ? whole : String.fromCodePoint(n);
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function stripTags(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

function truncate(text, max) {
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

async function fetchPage(path) {
  const res = await fetch(WIKI + path, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { "User-Agent": "classified-ccn-bot" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`SCP wiki returned ${res.status} for ${path}`);
  return res.text();
}

// The wiki has used three object-class layouts over the years, checked
// newest first: the ACS bar (Containment/Disruption/Risk), the "ocb" header
// box (SCP-3000 style), then the classic "<strong>Object Class:</strong> X".
function parseClasses(html) {
  const acs = (category) => {
    const m = html.match(new RegExp(`class-category">${category} Class:</div>\\s*<div class="class-text">([^<]*)</div>`, "i"));
    const value = m && stripTags(m[1]);
    return value && value.toLowerCase() !== "none" ? value[0].toUpperCase() + value.slice(1) : null;
  };
  const containment = acs("Containment");
  if (containment) {
    return { containment, secondary: acs("Secondary"), disruption: acs("Disruption"), risk: acs("Risk") };
  }

  const classic = html.match(/Object Class:?\s*<\/(?:strong|b|span)>\s*:?\s*([\s\S]{0,200}?)<\/(?:p|div)>/i);
  const value = classic && stripTags(classic[1]);
  return value ? { containment: truncate(value, 60) } : {};
}

function parseItemPage(html) {
  const description = html.match(/<strong>Description:?<\/strong>:?([\s\S]*?)<\/p>/i);
  const image = html.match(/<div class="scp-image-block[^"]*"[^>]*>\s*<img src="([^"]+)"/i);
  return {
    classes: parseClasses(html),
    // Footnote markers are stripped so "over time<sup>1</sup>" doesn't read as "over time1".
    description: description ? truncate(stripTags(description[1].replace(/<sup[^>]*footnoteref[\s\S]*?<\/sup>/gi, "")), 400) : null,
    image: image ? image[1] : null
  };
}

// Series 1 is SCP-001..999 at /scp-series, series N is (N-1)000..(N-1)999 at
// /scp-series-N. Joke/explained/archived entries aren't on these pages.
async function fetchNickname({ slug, number, joke }) {
  if (joke) return null;
  const series = Math.floor(number / 1000) + 1;
  const path = series === 1 ? "/scp-series" : `/scp-series-${series}`;

  let cached = seriesCache.get(path);
  if (!cached || Date.now() - cached.at > SERIES_CACHE_MS) {
    const html = await fetchPage(path);
    if (!html) return null;
    cached = { html, at: Date.now() };
    seriesCache.set(path, cached);
  }

  const m = cached.html.match(new RegExp(`<a href="/${slug}">[^<]*</a>\\s*-\\s*([\\s\\S]*?)</li>`, "i"));
  const nickname = m && stripTags(m[1]);
  return nickname || null;
}

function buildEmbed(scp, page, nickname) {
  const { containment, secondary, disruption, risk } = page.classes;
  const embed = new EmbedBuilder()
    .setTitle(truncate(nickname ? `${scp.label} — ${nickname}` : scp.label, 256))
    .setURL(`${WIKI}/${scp.slug}`)
    .setColor(0x8b0000)
    .setFooter({ text: "SCP Wiki · CC BY-SA 3.0" });

  if (page.description) embed.setDescription(page.description);
  if (page.image) embed.setThumbnail(page.image);

  const fields = [];
  if (containment) fields.push({ name: disruption || risk ? "Containment" : "Object Class", value: containment, inline: true });
  if (secondary) fields.push({ name: "Secondary", value: secondary, inline: true });
  if (disruption) fields.push({ name: "Disruption", value: disruption, inline: true });
  if (risk) fields.push({ name: "Risk", value: risk, inline: true });
  if (fields.length) embed.addFields(fields);

  return embed;
}

// Posted publicly, same as Random Paper — the ephemeral launcher can't become
// public, so the entry goes out as a separate followUp.
async function handleModalSubmit(interaction) {
  const scp = parseInput(interaction.fields.getTextInputValue("number"));
  if (!scp) {
    return interaction.update({ content: "That doesn't look like an SCP number — try something like `173`, `SCP-049` or `3000-J`.", components: [] });
  }

  // Ack before the wiki fetches below — see memory: ccn-bot-ack-before-network-io.
  await interaction.update({ content: `Looking up ${scp.label}...`, components: [] });

  let page;
  let nickname = null;
  try {
    const [html, nick] = await Promise.all([fetchPage(`/${scp.slug}`), fetchNickname(scp).catch(() => null)]);
    if (!html) {
      return interaction.editReply({ content: `${scp.label} doesn't exist on the SCP Wiki.` });
    }
    page = parseItemPage(html);
    nickname = nick;
  } catch (err) {
    console.error("SCP lookup failed:", err);
    return interaction.editReply({ content: "Couldn't reach the SCP Wiki — try again in a bit." });
  }

  await interaction.followUp({ embeds: [buildEmbed(scp, page, nickname)] });
  await interaction.editReply({ content: "Posted." });
}

module.exports = { MODAL_ID, start, handleModalSubmit, parseInput, parseItemPage, fetchPage, fetchNickname, WIKI };
