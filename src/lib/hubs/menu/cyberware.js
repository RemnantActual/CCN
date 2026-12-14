const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } = require("discord.js");
const config = require("../../../config");
const cyberware = require("../../cyberware");
const tokens = require("../../tokens");
const { isPublic, deliver } = require("./deliver");

// /m Cyberware: shows a member's chrome, the catalog, and the server roster.
// Chrome is bought through /m Tokens -> Rewards or applied by an admin.
// Respects /m public:True for showing off a loadout.
//
// Swap trades a piece for another in the same slot (pay or get back the
// difference, no Cryo fee). Sell pulls chrome from a slot whose organic part
// is in Cryo, for its full price. Both act on whoever presses, and their
// confirm buttons carry the piece the member saw, so a stale panel can't
// trade something else.

const ROSTER_ID = "mn:cyb:roster";
const MINE_ID = "mn:cyb:mine";
const SWAP_ID = "mn:cyb:swap";
const SELL_ID = "mn:cyb:sell";
const SWAP_SLOT_ID = "mn:cyb:swapslot";
const SWAP_PICK_PREFIX = "mn:cyb:swappick:";
const SWAP_GO_PREFIX = "mn:cyb:swapgo:";
const SELL_SLOT_ID = "mn:cyb:sellslot";
const SELL_GO_PREFIX = "mn:cyb:sellgo:";
const COLOR = 0x00e5ff;
const EMBED_LIMIT = 4000;

const clip = (text) => (text.length > EMBED_LIMIT ? `${text.slice(0, EMBED_LIMIT - 1)}…` : text);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const backRow = (id = MINE_ID, label = "Back") => new ActionRowBuilder().addComponents(button(id, label));

function chromeEmbed(user, member) {
  const installed = cyberware.getInstalled(user.id);
  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🦾 ${user.displayName ?? user.username}'s cyberware`)
    .setDescription(clip(installed.map(cyberware.formatInstall).join("\n") || "No chrome installed."))
    .setFooter({ text: `${installed.length}/${cyberware.maxInstallsFor(member)} installed · RP only` });
}

function panel(user, member, note = "") {
  const installed = cyberware.getInstalled(user.id);
  const catalog = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle("Catalog")
    .setDescription(cyberware.formatCatalog() || "The catalog is empty.")
    .setFooter({ text: "Buy chrome with /m → Tokens → Rewards. Swap or sell what you have here." });
  return {
    content: note,
    embeds: [chromeEmbed(user, member), catalog],
    components: [
      new ActionRowBuilder().addComponents(
        button(SWAP_ID, "Swap", ButtonStyle.Primary).setEmoji("🔁").setDisabled(!installed.length),
        button(SELL_ID, "Sell").setEmoji("🧊").setDisabled(!installed.some((row) => row.cryo)),
        button(ROSTER_ID, "Server roster")
      )
    ]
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

// "Pay 1 Full Spectrum", "Get back 1 Blue", "Pay 1 Blue, get back 1 Green", "Even trade".
function differenceText({ pay, refund }) {
  const parts = [];
  if (!tokens.isEmpty(pay)) parts.push(`pay ${tokens.formatPlain(pay)}`);
  if (!tokens.isEmpty(refund)) parts.push(`get back ${tokens.formatPlain(refund)}`);
  const text = parts.join(", ") || "even trade";
  return text[0].toUpperCase() + text.slice(1);
}

const slotOption = (row, slotKey, description) => ({
  label: cyberware.slotInfo(row.slot)?.label ?? row.slot,
  value: row.slot,
  description: description.slice(0, 100),
  default: row.slot === slotKey
});

// Swap: pick one of your chromed slots, then the piece to trade it for.
function swapPanel(user, slotKey = null, note = "") {
  const installed = cyberware.getInstalled(user.id);
  if (!installed.length) return { content: "You have no chrome to swap.", embeds: [], components: [backRow()] };
  const rows = [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(SWAP_SLOT_ID)
        .setPlaceholder("Which slot?")
        .addOptions(installed.map((row) => slotOption(row, slotKey, `Now: ${row.item_name}`)))
    )
  ];
  let body = "**Swap chrome.** Trade a piece for another in the same slot. You pay the difference in price, or get it back. No Cryo fee.";
  const row = slotKey && installed.find((r) => r.slot === slotKey);
  if (row) {
    const options = cyberware.CATALOG.filter((item) => item.slot === slotKey && item.name !== row.item_name)
      .map((item) => ({ item, quote: cyberware.quoteSwap(user.id, item) }))
      .filter(({ quote }) => !quote.problem)
      .slice(0, 25)
      .map(({ item, quote }) => ({ label: item.name.slice(0, 100), value: item.id, description: differenceText(quote).slice(0, 100) }));
    if (!cyberware.priceOf(cyberware.itemByName(row.item_name))) body += `\n\n⚠️ ${cyberware.tradeProblem("retired")}`;
    else if (!options.length) body += "\n\nNothing else fits that slot.";
    else
      rows.push(
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(SWAP_PICK_PREFIX + slotKey).setPlaceholder(`Trade ${row.item_name} for...`.slice(0, 150)).addOptions(options))
      );
  }
  rows.push(backRow());
  return { content: `${note ? note + "\n\n" : ""}${body}`, embeds: [], components: rows };
}

function swapConfirm(user, newItem) {
  const quote = cyberware.quoteSwap(user.id, newItem);
  if (quote.problem) return swapPanel(user, newItem.slot, `⚠️ ${cyberware.tradeProblem(quote.problem)}`);
  const affordable = tokens.canAfford(tokens.getBalances(user.id), quote.pay);
  const lines = [`Swap **${quote.oldItem.name}** for **${newItem.name}**?`, `↳ ${newItem.description}`, ""];
  if (!tokens.isEmpty(quote.pay)) lines.push(`**You pay:** ${tokens.formatAmounts(quote.pay)}`);
  if (!tokens.isEmpty(quote.refund)) lines.push(`**You get back:** ${tokens.formatAmounts(quote.refund)}`);
  if (tokens.isEmpty(quote.pay) && tokens.isEmpty(quote.refund)) lines.push("**Even trade:** nothing to pay.");
  if (!affordable) lines.push("", "⚠️ You don't have the tokens for this yet.");
  return {
    content: lines.join("\n"),
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        button(`${SWAP_GO_PREFIX}${quote.oldItem.id}:${newItem.id}`, "Swap", ButtonStyle.Success).setDisabled(!affordable),
        button(SWAP_ID, "Cancel")
      )
    ]
  };
}

// Sell: only slots whose organic part is in Cryo.
function sellPanel(user, note = "") {
  const cryoRows = cyberware.getInstalled(user.id).filter((row) => row.cryo);
  const body =
    "**Sell chrome.** You get its full price back and your organic part comes out of Cryo, leaving the slot empty. Slots whose organic part was discarded can only be swapped.";
  if (!cryoRows.length) return { content: `${note ? note + "\n\n" : ""}${body}\n\nNone of your slots have an organic part in Cryo.`, embeds: [], components: [backRow()] };
  const options = cryoRows.map((row) => {
    const quote = cyberware.quoteSale(user.id, row.slot);
    return slotOption(row, null, `${row.item_name} · ${quote.problem ? "no trade-in value" : `get back ${tokens.formatPlain(quote.refund)}`}`);
  });
  return {
    content: `${note ? note + "\n\n" : ""}${body}`,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(SELL_SLOT_ID).setPlaceholder("Which slot?").addOptions(options)), backRow()]
  };
}

function sellConfirm(user, slot) {
  const quote = cyberware.quoteSale(user.id, slot);
  if (quote.problem) return sellPanel(user, `⚠️ ${cyberware.tradeProblem(quote.problem)}`);
  const slotLabel = (cyberware.slotInfo(slot)?.label ?? slot).toLowerCase();
  return {
    content: `Sell **${quote.item.name}**?\n\n**You get back:** ${tokens.formatAmounts(quote.refund)}\nYour organic ${slotLabel} comes out of Cryo and the slot is left empty.`,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(button(`${SELL_GO_PREFIX}${quote.item.id}:${slot}`, "Sell", ButtonStyle.Danger), button(SELL_ID, "Cancel"))]
  };
}

// Admins hear about trades the same way they hear about chrome purchases.
async function alertAdmins(interaction, content) {
  const alerts = await interaction.client?.channels?.fetch(config.channels.adminAlerts).catch(() => null);
  await alerts?.send({ content, allowedMentions: { parse: [] } }).catch(() => {});
}

async function doSwap(interaction) {
  const user = interaction.user;
  const [oldId, newId] = interaction.customId.slice(SWAP_GO_PREFIX.length).split(":");
  const newItem = cyberware.getItem(newId);
  if (!newItem) return interaction.update(swapPanel(user, null, "⚠️ That piece isn't in the catalog anymore."));
  const result = cyberware.swap(user.id, oldId, newItem);
  if (!result.ok) return interaction.update(swapPanel(user, newItem.slot, `⚠️ ${cyberware.tradeProblem(result.reason)}`));
  const money = [!tokens.isEmpty(result.pay) && `paid ${tokens.formatAmounts(result.pay)}`, !tokens.isEmpty(result.refund) && `got back ${tokens.formatAmounts(result.refund)}`]
    .filter(Boolean)
    .join(", ");
  await interaction.update(panel(user, interaction.member, `🔁 Swapped **${result.oldItem.name}** for **${newItem.name}**${money ? `: ${money}` : ", even trade"}.`));
  return alertAdmins(interaction, `🔁 <@${user.id}> swapped **${result.oldItem.name}** for **${newItem.name}**${money ? ` (${money})` : ""}.`);
}

async function doSell(interaction) {
  const user = interaction.user;
  const [itemId, slot] = interaction.customId.slice(SELL_GO_PREFIX.length).split(":");
  const result = cyberware.sell(user.id, itemId, slot);
  if (!result.ok) return interaction.update(sellPanel(user, `⚠️ ${cyberware.tradeProblem(result.reason)}`));
  await interaction.update(panel(user, interaction.member, `🧊 Sold **${result.item.name}** for ${tokens.formatAmounts(result.refund)}. Your organic part is back from Cryo.`));
  return alertAdmins(interaction, `🧊 <@${user.id}> sold **${result.item.name}** (${tokens.formatAmounts(result.refund)} back) and took their organic part out of Cryo.`);
}

async function handleButton(interaction) {
  const id = interaction.customId;
  if (id === MINE_ID) return interaction.update(panel(interaction.user, interaction.member));
  if (id === SWAP_ID) return interaction.update(swapPanel(interaction.user));
  if (id === SELL_ID) return interaction.update(sellPanel(interaction.user));
  if (id.startsWith(SWAP_GO_PREFIX)) return doSwap(interaction);
  if (id.startsWith(SELL_GO_PREFIX)) return doSell(interaction);
  return interaction.update({ content: "", embeds: [rosterEmbed()], components: [backRow()] });
}

async function handleSelectMenu(interaction) {
  const id = interaction.customId;
  const value = interaction.values[0];
  if (id === SWAP_SLOT_ID) return interaction.update(swapPanel(interaction.user, value));
  if (id === SELL_SLOT_ID) return interaction.update(sellConfirm(interaction.user, value));
  const item = cyberware.getItem(value);
  if (!item) return interaction.update(swapPanel(interaction.user, null, "⚠️ That piece isn't in the catalog anymore."));
  return interaction.update(swapConfirm(interaction.user, item));
}

const isCyberwareButton = (id) =>
  [ROSTER_ID, MINE_ID, SWAP_ID, SELL_ID].includes(id) || id.startsWith(SWAP_GO_PREFIX) || id.startsWith(SELL_GO_PREFIX);
const isCyberwareSelect = (id) => id === SWAP_SLOT_ID || id === SELL_SLOT_ID || id.startsWith(SWAP_PICK_PREFIX);

module.exports = { start, handleButton, handleSelectMenu, isCyberwareButton, isCyberwareSelect, differenceText };
