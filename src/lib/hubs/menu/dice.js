const { ActionRowBuilder, StringSelectMenuBuilder } = require("discord.js");
const { setState, getState, clearState } = require("../pendingState");

// Formerly the standalone /dice command; now a /m button. The slash
// command's `count` option became a first dropdown, since a hub button has
// no options of its own: Dice -> how many (1-20) -> die type -> public roll.

const COUNT_SELECT_ID = "mn:dice:count";
const TYPE_SELECT_ID = "mn:dice:type";
const DIE_SIZES = [4, 6, 8, 10, 12, 20, 100];

function countComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(COUNT_SELECT_ID)
        .setPlaceholder("How many dice?")
        .addOptions(Array.from({ length: 20 }, (_, i) => ({ label: String(i + 1), value: String(i + 1) })))
    )
  ];
}

function typeComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(TYPE_SELECT_ID)
        .setPlaceholder("Die type...")
        .addOptions(DIE_SIZES.map((sides) => ({ label: `d${sides}`, value: String(sides) })))
    )
  ];
}

// Individual rolls are shown alongside the total (not just the total) so a
// roll can't be taken on faith -- skip the redundant bracket list for a
// single die, where it'd just repeat the total.
function rollResult(user, count, sides) {
  const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
  const total = rolls.reduce((a, b) => a + b, 0);
  const breakdown = count > 1 ? ` [${rolls.join(", ")}]` : "";
  return `${user} rolled ${count}d${sides}:${breakdown} **${total}**`;
}

// Entry point for a main-menu "Dice" click.
async function start(interaction) {
  return interaction.update({ content: "How many dice?", components: countComponents() });
}

async function handleCountSelect(interaction) {
  const count = Number(interaction.values[0]);
  setState(interaction.message.id, { count });
  return interaction.update({ content: `Rolling ${count} ${count === 1 ? "die" : "dice"} — pick a type:`, components: typeComponents() });
}

async function handleTypeSelect(interaction) {
  const { count } = getState(interaction.message.id);
  clearState(interaction.message.id);
  if (!count) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const sides = Number(interaction.values[0]);

  // Ack before any network I/O below (the followUp/editReply calls).
  await interaction.update({ content: "Rolling...", components: [] });

  // Posted publicly, same as menu/random.js — a followUp, not an edit to the
  // ephemeral launcher.
  await interaction.followUp({ content: rollResult(interaction.user, count, sides) });
  await interaction.editReply({ content: "Posted." });
}

module.exports = { COUNT_SELECT_ID, TYPE_SELECT_ID, start, handleCountSelect, handleTypeSelect, rollResult };
