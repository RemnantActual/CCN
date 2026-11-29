const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const tokens = require("../tokens");
const { tokenButtonRows, stepperRow, stepAmount } = require("./admin/tokens");

// The "pick a token, set an amount, add it" reward screens, shared by quests
// and bounties (the /a Order flow has its own copy and is left as it is).
// Flow state lives in pendingState under { reward, rtoken, ramount }.
//
// createRewardBuilder(prefix, opts) returns:
//   rewardScreen(state, note)  the token picker + Next / Clear / extras
//   amountScreen(state)        the stepper for one token
//   step(id, state)            for a reward-builder button: { patch, screen, note }
//                              (screen is "reward" or "amount"), else null.
//                              The Next button isn't handled here: check ids.next.
// opts:
//   nextLabel        label for the Next button
//   header(state)    optional line shown above the reward (e.g. a balance)
//   extraButtons()   buttons to add after Next / Clear (e.g. Cancel)
//   maxFor(state, token)  optional cap on the total of one token (balance)
function createRewardBuilder(prefix, opts = {}) {
  const ids = {
    tok: prefix + "rtok:",
    step: prefix + "rstep:",
    add: prefix + "radd",
    back: prefix + "rback",
    clear: prefix + "rclear",
    next: prefix + "rnext"
  };
  const extra = () => (opts.extraButtons ? opts.extraButtons() : []);
  const cap = (state, token) => (opts.maxFor ? opts.maxFor(state, token) : Infinity);

  function rewardScreen(state, note = "") {
    const reward = state.reward ?? {};
    const hasReward = Object.values(reward).some((n) => n > 0);
    const header = opts.header ? opts.header(state) + "\n\n" : "";
    return {
      content: `${note ? note + "\n\n" : ""}${header}**Reward so far:** ${hasReward ? tokens.formatAmounts(reward) : "nothing yet"}\n\nPick a token to add to the reward:`,
      embeds: [],
      components: [
        ...tokenButtonRows(ids.tok),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(ids.next).setLabel(opts.nextLabel ?? "Next").setStyle(ButtonStyle.Success).setDisabled(!hasReward),
          new ButtonBuilder().setCustomId(ids.clear).setLabel("Clear reward").setStyle(ButtonStyle.Secondary).setDisabled(!hasReward),
          ...extra()
        )
      ]
    };
  }

  function amountScreen(state) {
    const already = state.reward?.[state.rtoken] ?? 0;
    const room = cap(state, state.rtoken) - already;
    const limit = Number.isFinite(room) ? `\n_You can add up to ${Math.max(0, room)} more._` : "";
    return {
      content: `How many ${tokens.emoji(state.rtoken)} **${tokens.label(state.rtoken)}**?${limit}`,
      embeds: [],
      components: [
        stepperRow(ids.step, state.ramount),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(ids.add)
            .setLabel("Add to reward")
            .setStyle(ButtonStyle.Success)
            .setDisabled(state.ramount === 0 || state.ramount > room),
          new ButtonBuilder().setCustomId(ids.back).setLabel("Back").setStyle(ButtonStyle.Secondary)
        )
      ]
    };
  }

  function step(id, state) {
    if (id.startsWith(ids.tok)) {
      const token = id.slice(ids.tok.length);
      if (!tokens.TOKEN_KEYS.includes(token)) return null;
      return { patch: { rtoken: token, ramount: 0 }, screen: "amount" };
    }
    if (id.startsWith(ids.step)) return { patch: { ramount: stepAmount(state.ramount ?? 0, id, ids.step) }, screen: "amount" };
    if (id === ids.back) return { patch: {}, screen: "reward" };
    if (id === ids.clear) return { patch: { reward: {} }, screen: "reward" };
    if (id === ids.add) {
      const reward = state.reward ?? {};
      const total = (reward[state.rtoken] ?? 0) + (state.ramount ?? 0);
      if (!state.rtoken || !state.ramount) return { patch: {}, screen: "reward" };
      if (total > cap(state, state.rtoken)) return { patch: {}, screen: "reward", note: `⚠️ You don't have that many ${tokens.label(state.rtoken)}.` };
      return { patch: { reward: { ...reward, [state.rtoken]: total } }, screen: "reward" };
    }
    return null;
  }

  return { ids, rewardScreen, amountScreen, step };
}

module.exports = { createRewardBuilder };
