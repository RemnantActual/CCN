const { ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder, MessageFlags } = require("discord.js");
const config = require("../../../config");
const tokens = require("../../tokens");
const { isTrustedFewPlus } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");

// /a Tokens: grant or remove a member's tokens, all buttons, no modals.
// member picker -> token menu -> amount menu -> (grant/remove) -> token menu.
// The token buttons and amount stepper builders are shared with /a Order's
// reward builder, parameterized by custom-id prefix.

const USER_SELECT_ID = "ab:tokens:user";
const PICK_PREFIX = "ab:tokens:pick:";
const STEP_PREFIX = "ab:tokens:step:";
const TO_USERS_ID = "ab:tokens:to-users";
const TO_TOKENS_ID = "ab:tokens:to-tokens";
const GRANT_ID = "ab:tokens:grant";
const REMOVE_ID = "ab:tokens:remove";
const CANCEL_ID = "ab:tokens:cancel";

// Three rows: primaries, secondaries, Full Spectrum + any extra buttons.
function tokenButtonRows(pickPrefix, extraButtons = []) {
  const button = (t) =>
    new ButtonBuilder().setCustomId(pickPrefix + t.key).setLabel(t.label).setEmoji(tokens.buttonEmoji(t.key)).setStyle(ButtonStyle.Secondary);
  return [1, 2, 3].map((tier, i) =>
    new ActionRowBuilder().addComponents(...tokens.TOKENS.filter((t) => t.tier === tier).map(button), ...(i === 2 ? extraButtons : []))
  );
}

// -5 -1 [n] +1 +5. The middle button is a disabled readout.
function stepperRow(stepPrefix, amount) {
  const step = (delta) =>
    new ButtonBuilder()
      .setCustomId(stepPrefix + delta)
      .setLabel(delta > 0 ? `+${delta}` : `−${-delta}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(delta < 0 && amount === 0);
  return new ActionRowBuilder().addComponents(
    step(-5),
    step(-1),
    new ButtonBuilder().setCustomId(stepPrefix + "readout").setLabel(String(amount)).setStyle(ButtonStyle.Primary).setDisabled(true),
    step(1),
    step(5)
  );
}

// Applies a stepper press. Never below 0.
function stepAmount(amount, customId, stepPrefix) {
  return Math.max(0, amount + Number(customId.slice(stepPrefix.length)));
}

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Member whose tokens to change..."))];
}

const backButton = (id) => new ButtonBuilder().setCustomId(id).setLabel("Back").setStyle(ButtonStyle.Secondary);

function tokenMenu(state, note = "") {
  return {
    content: `${note ? note + "\n\n" : ""}**${state.member.tag}**'s tokens:\n${tokens.formatBalances(tokens.getBalances(state.member.id))}\n\nPick a token to change:`,
    components: tokenButtonRows(PICK_PREFIX, [backButton(TO_USERS_ID)])
  };
}

function amountMenu(state) {
  const balance = tokens.getBalance(state.member.id, state.token);
  return {
    content: `**${state.member.tag}** · ${tokens.emoji(state.token)} ${tokens.label(state.token)}\nCurrent balance: **${balance}**\n\nSet an amount, then Grant or Remove:`,
    components: [
      stepperRow(STEP_PREFIX, state.amount),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(GRANT_ID).setLabel("Grant").setStyle(ButtonStyle.Success).setDisabled(state.amount === 0),
        new ButtonBuilder().setCustomId(REMOVE_ID).setLabel("Remove").setStyle(ButtonStyle.Danger).setDisabled(state.amount === 0),
        backButton(TO_TOKENS_ID),
        new ButtonBuilder().setCustomId(CANCEL_ID).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
      )
    ]
  };
}

// Returns the panel state if this press is allowed, otherwise replies and
// returns null. The panel is ephemeral, so only its opener can normally see
// it; the id check is defense in depth.
async function ownState(interaction) {
  const state = getState(interaction.message.id);
  if (!state.adminId) {
    await interaction.update({ content: "This panel expired. Open it again with `/a` → Tokens.", components: [] });
    return null;
  }
  if (state.adminId !== interaction.user.id) {
    await interaction.reply({ content: "This isn't your panel.", flags: MessageFlags.Ephemeral });
    return null;
  }
  return state;
}

// Also the entry point from /m Status's admin buttons, which already know the member.
function startFor(interaction, user) {
  const state = setState(interaction.message.id, { adminId: interaction.user.id, member: { id: user.id, tag: user.tag }, token: null, amount: 0 });
  return interaction.update(tokenMenu(state));
}

function handleUserSelect(interaction) {
  return startFor(interaction, interaction.users.first());
}

async function handleButton(interaction) {
  const id = interaction.customId;
  const state = await ownState(interaction);
  if (!state) return;

  if (id === TO_USERS_ID) {
    clearState(interaction.message.id);
    // Keep a /m-launched panel's "Back to menu" pointing at /m.
    if (state.fromMenu) setState(interaction.message.id, { fromMenu: true });
    return interaction.update({ content: "Whose tokens do you want to change?", components: components() });
  }
  if (id === CANCEL_ID) {
    clearState(interaction.message.id);
    return interaction.update({ content: "Closed.", components: [] });
  }
  if (id === TO_TOKENS_ID) return interaction.update(tokenMenu(setState(interaction.message.id, { token: null, amount: 0 })));
  if (id.startsWith(PICK_PREFIX)) {
    return interaction.update(amountMenu(setState(interaction.message.id, { token: id.slice(PICK_PREFIX.length), amount: 0 })));
  }
  if (id.startsWith(STEP_PREFIX)) {
    return interaction.update(amountMenu(setState(interaction.message.id, { amount: stepAmount(state.amount, id, STEP_PREFIX) })));
  }
  if (id === GRANT_ID || id === REMOVE_ID) return applyChange(interaction, state, id === GRANT_ID);
}

async function applyChange(interaction, state, isGrant) {
  // Live tier re-check at the point of use, same as every /a action.
  if (!isTrustedFewPlus(interaction.member)) {
    return interaction.reply({ content: "This requires Trusted Few tier or higher.", flags: MessageFlags.Ephemeral });
  }
  const { member, token, amount } = state;
  if (!token || amount <= 0) return interaction.update(amountMenu(state));

  const meta = { reason: isGrant ? "admin_grant" : "admin_remove", actorId: interaction.user.id };
  let note, changed, balance;
  if (isGrant) {
    balance = tokens.grant(member.id, token, amount, meta);
    changed = amount;
    note = `✅ Granted ${tokens.emoji(token)} **${amount}** ${tokens.label(token)}. New balance: **${balance}**.`;
  } else {
    const result = tokens.remove(member.id, token, amount, meta);
    ({ balance } = result);
    changed = result.removed;
    note = result.capped
      ? `✅ Removed ${tokens.emoji(token)} **${result.removed}** ${tokens.label(token)} (capped at their balance; you asked for ${amount}). New balance: **${balance}**.`
      : `✅ Removed ${tokens.emoji(token)} **${result.removed}** ${tokens.label(token)}. New balance: **${balance}**.`;
  }

  await interaction.update(tokenMenu(setState(interaction.message.id, { token: null, amount: 0 }), note));

  if (changed > 0) {
    const verb = isGrant ? "granted" : "removed";
    const capped = !isGrant && changed < amount ? ` (asked for ${amount}, capped at balance)` : "";
    const channel = await interaction.client.channels.fetch(config.channels.tokenLog).catch(() => null);
    await channel
      ?.send({
        content: `🪙 <@${interaction.user.id}> ${verb} ${tokens.emoji(token)} **${changed}** ${tokens.label(token)} ${isGrant ? "to" : "from"} <@${member.id}>${capped}. New balance: **${balance}**.`,
        allowedMentions: { parse: [] }
      })
      .catch(() => {});
  }
}

const isTokensButton = (id) => id.startsWith("ab:tokens:");

module.exports = { USER_SELECT_ID, components, startFor, handleUserSelect, handleButton, isTokensButton, tokenButtonRows, stepperRow, stepAmount };
