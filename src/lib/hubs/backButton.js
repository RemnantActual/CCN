const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require("discord.js");

// Every menu screen of a hub (/a, /m, /lfg, /ron) gets a "Back to menu"
// button that returns to that hub's main menu. Rather than every flow module
// adding it by hand, interactionCreate.js calls withBackButton() before
// dispatching a hub interaction, which wraps that interaction's
// update()/editReply() so any screen WITH components gets the button
// appended. Screens with no components (finished results) are left alone,
// and so is any screen that already shows a main-menu button (the main menu
// itself, or a screen that already has Back) -- detected by the hub's
// "<hub>:main:" custom-id prefix, which the back id shares.

const BACK_KEY = "back";
const MAX_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;

const toJSON = (row) => (typeof row.toJSON === "function" ? row.toJSON() : row);

function addBack(payload, mainPrefix) {
  if (!payload || typeof payload !== "object" || !payload.components?.length) return payload;
  const rows = payload.components.map(toJSON);
  const ids = rows.flatMap((r) => r.components.map((c) => c.custom_id ?? ""));
  if (ids.some((id) => id.startsWith(mainPrefix))) return payload;

  const back = new ButtonBuilder().setCustomId(mainPrefix + BACK_KEY).setLabel("Back to menu").setEmoji("↩️").setStyle(ButtonStyle.Secondary).toJSON();
  if (rows.length < MAX_ROWS) {
    rows.push(new ActionRowBuilder().addComponents(ButtonBuilder.from(back)).toJSON());
  } else {
    // Five rows already: squeeze it into the last row if that's a button row with room.
    const last = rows[rows.length - 1];
    const allButtons = last.components.every((c) => c.type === ComponentType.Button);
    if (!allButtons || last.components.length >= MAX_BUTTONS_PER_ROW) return payload;
    rows[rows.length - 1] = { ...last, components: [...last.components, back] };
  }
  return { ...payload, components: rows };
}

// Wraps interaction.update/editReply for this one interaction.
function withBackButton(interaction, mainPrefix) {
  for (const method of ["update", "editReply"]) {
    if (typeof interaction[method] !== "function") continue;
    const original = interaction[method].bind(interaction);
    interaction[method] = (payload) => original(addBack(payload, mainPrefix));
  }
  return interaction;
}

const isBack = (customId, mainPrefix) => customId === mainPrefix + BACK_KEY;

module.exports = { withBackButton, addBack, isBack };
