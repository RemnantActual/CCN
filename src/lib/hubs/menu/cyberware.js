const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const cyberware = require("../../cyberware");
const { isPublic, deliver } = require("./deliver");

// /m Cyberware: shows a member's chrome, the catalog, and the server roster.
// Chrome is bought through /m Tokens -> Rewards or applied by an admin.
// Respects /m public:True for showing off a loadout.

const ROSTER_ID = "mn:cyb:roster";
const MINE_ID = "mn:cyb:mine";
const COLOR = 0x00e5ff;
const EMBED_LIMIT = 4000;

const clip = (text) => (text.length > EMBED_LIMIT ? `${text.slice(0, EMBED_LIMIT - 1)}…` : text);

function chromeEmbed(user, member) {
  const installed = cyberware.getInstalled(user.id);
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🦾 ${user.displayName ?? user.username}'s cyberware`)
    .setDescription(clip(installed.map(cyberware.formatInstall).join("\n") || "No chrome installed."))
    .setFooter({ text: `${installed.length}/${cyberware.maxInstallsFor(member)} installed · RP only` });
}

function panel(user, member) {
  const catalog = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle("Catalog")
    .setDescription(cyberware.formatCatalog() || "The catalog is empty.")
    .setFooter({ text: "Buy chrome with /m → Tokens → Rewards." });
  return {
    content: "",
    embeds: [chromeEmbed(user, member), catalog],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(ROSTER_ID).setLabel("Server roster").setStyle(ButtonStyle.Secondary))]
  };
}

// Entry point for a main-menu "Cyberware" click.
async function start(interaction) {
  if (!isPublic(interaction)) return interaction.update(panel(interaction.user, interaction.member));
  await interaction.update({ content: "Posting...", components: [] });
  return deliver(interaction, { embeds: [chromeEmbed(interaction.user, interaction.member)] }, true);
}

function rosterEmbed() {
  const byMember = new Map();
  for (const row of cyberware.getRoster()) {
    byMember.set(row.discord_id, [...(byMember.get(row.discord_id) ?? []), row.item_name]);
  }
  const lines = [...byMember].map(([id, items]) => `<@${id}>: ${items.join(", ")}`);
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle("🦾 Installed so far")
    .setDescription(clip(lines.join("\n") || "Nobody has any chrome yet."));
}

async function handleButton(interaction) {
  if (interaction.customId === MINE_ID) return interaction.update(panel(interaction.user, interaction.member));
  return interaction.update({
    content: "",
    embeds: [rosterEmbed()],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(MINE_ID).setLabel("Back").setStyle(ButtonStyle.Secondary))]
  });
}

const isCyberwareButton = (id) => id === ROSTER_ID || id === MINE_ID;

module.exports = { start, handleButton, isCyberwareButton };
