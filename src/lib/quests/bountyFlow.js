const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} = require("discord.js");
const config = require("../../config");
const tokens = require("../tokens");
const quests = require("./quests");
const board = require("./board");
const { getMemberTier } = require("../permissions");
const { setState, getState, clearState } = require("../hubs/pendingState");
const { createRewardBuilder } = require("../hubs/rewardBuilder");

// Posting a bounty and managing your own: "qst:b:*". Opened from the board's
// buttons (a private reply) or /m → Quests (in place). Steps share the one
// ephemeral message, so pendingState is keyed by its id:
//   reward builder -> details modal -> preview -> Post (escrow taken here)
// My bounties: list -> pick one -> Cancel (escrow refunded).

const PREFIX = "qst:b:";
const NEW_ID = board.NEW_BOUNTY_ID;
const MINE_ID = board.MY_BOUNTIES_ID;
const DETAILS_MODAL_ID = "qst:b:details";
const POST_ID = "qst:b:post";
const ABORT_ID = "qst:b:abort";
const CANCEL_PICK_ID = "qst:b:cancelpick";
const CANCEL_PREFIX = "qst:b:cancel:";
const DEFAULT_DAYS = 7;

const abortButton = () => new ButtonBuilder().setCustomId(ABORT_ID).setLabel("Discard").setStyle(ButtonStyle.Secondary);

const builder = createRewardBuilder(PREFIX, {
  nextLabel: "Next: details",
  header: (state) => `**New bounty.** The reward is taken from your balance now and held until you approve a hunter (or refunded if you cancel or it expires).\n\n**Your tokens:**\n${tokens.formatBalances(tokens.getBalances(state.posterId))}`,
  extraButtons: () => [abortButton()],
  maxFor: (state, token) => tokens.getBalance(state.posterId, token)
});

function eligibility(interaction) {
  if (!interaction.inGuild() || !getMemberTier(interaction.member)) return "Only server members can post bounties.";
  if (quests.listOpenBountiesBy(interaction.user.id).length >= quests.maxOpenBounties()) {
    return `You already have ${quests.maxOpenBounties()} open bounties. Close or cancel one first (My bounties).`;
  }
  return null;
}

const isEphemeral = (interaction) => !!interaction.message?.flags?.has(MessageFlags.Ephemeral);

// Shows a screen on the flow's own message, opening one if needed, and
// returns that message's id so state can be keyed by it.
async function show(interaction, payload) {
  if (isEphemeral(interaction)) {
    await interaction.update(payload);
    return interaction.message.id;
  }
  await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  const reply = await interaction.fetchReply();
  return reply.id;
}

async function start(interaction) {
  const problem = eligibility(interaction);
  if (problem) return board.respond(interaction, { content: problem, embeds: [], components: [] });
  const state = { posterId: interaction.user.id, reward: {} };
  // A screen shown in place keeps its id; a fresh reply's id is only known
  // after it's sent, so state is set right after (sync, before any click).
  if (isEphemeral(interaction)) setState(interaction.message.id, state);
  const messageId = await show(interaction, builder.rewardScreen(state));
  setState(messageId, state);
}

function previewPayload(state) {
  const days = state.days || DEFAULT_DAYS;
  return {
    content: `Preview. Posting takes ${tokens.formatAmounts(state.reward)} from your balance into escrow.`,
    embeds: [
      new EmbedBuilder()
        .setColor(0xb33a3a)
        .setTitle(`🎯 Bounty: ${state.title}`)
        .setDescription(state.description)
        .addFields(
          { name: "Reward", value: tokens.formatAmounts(state.reward), inline: true },
          { name: "Open for", value: `${days} day${days === 1 ? "" : "s"}`, inline: true }
        )
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(POST_ID).setLabel("Post bounty").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(builder.ids.back).setLabel("Edit reward").setStyle(ButtonStyle.Secondary),
        abortButton()
      )
    ]
  };
}

function detailsModal(state) {
  const input = (id, label, style, max, required, value, placeholder) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required);
    if (value) t.setValue(String(value));
    if (placeholder) t.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder()
    .setCustomId(DETAILS_MODAL_ID)
    .setTitle("Bounty details")
    .addComponents(
      input("title", "Title", TextInputStyle.Short, quests.MAX_TITLE, true, state.title, "e.g. Find me a co-op partner for Elden Ring"),
      input("description", "What does the hunter have to do?", TextInputStyle.Paragraph, quests.MAX_DESCRIPTION, true, state.description),
      input("days", `Days open (1-${quests.MAX_DAYS}, blank = ${DEFAULT_DAYS})`, TextInputStyle.Short, 2, false, state.days || "")
    );
}

async function ownState(interaction) {
  const state = getState(interaction.message?.id);
  if (!state.posterId) {
    await interaction.update({ content: "This expired. Start again from the quest board or `/m` → Quests.", embeds: [], components: [] });
    return null;
  }
  return state;
}

// ---------- My bounties ----------

function minePayload(userId, note = "") {
  const mine = quests.listOpenBountiesBy(userId);
  const lines = mine.map((q) => `**#${q.id} · ${q.title}** · ${tokens.formatAmounts(q.reward)} · ${quests.pendingClaimCount(q.id)} pending claim(s)`);
  const components = mine.length
    ? [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(CANCEL_PICK_ID)
            .setPlaceholder("Pick one to cancel (refunds your tokens)…")
            .addOptions(mine.map((q) => ({ label: `#${q.id} ${q.title}`.slice(0, 100), value: String(q.id) })))
        )
      ]
    : [];
  return {
    content: `${note ? note + "\n\n" : ""}${mine.length ? `**Your open bounties:**\n${lines.join("\n")}\n\nClaims come to your DMs to approve or deny.` : "You have no open bounties."}`,
    embeds: [],
    components
  };
}

async function handleCancelPick(interaction) {
  const quest = quests.getQuest(Number(interaction.values[0]));
  if (!quest || quest.poster_id !== interaction.user.id || quest.status !== "open") {
    return interaction.update(minePayload(interaction.user.id, "That bounty isn't open any more."));
  }
  return interaction.update({
    content: `Cancel bounty **#${quest.id} · ${quest.title}**? Your ${tokens.formatAmounts(quest.reward)} come back to you, and pending claims can't be approved after this.`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(CANCEL_PREFIX + quest.id).setLabel("Yes, cancel it").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(MINE_ID).setLabel("Back").setStyle(ButtonStyle.Secondary)
      )
    ]
  });
}

async function handleCancel(interaction) {
  const questId = Number(interaction.customId.slice(CANCEL_PREFIX.length));
  const quest = quests.getQuest(questId);
  if (!quest || quest.poster_id !== interaction.user.id) return interaction.update(minePayload(interaction.user.id, "That isn't your bounty."));
  const closed = quests.cancel(questId, interaction.user.id);
  await interaction.update(minePayload(interaction.user.id, closed ? `Bounty #${questId} cancelled. ${tokens.formatAmounts(quest.reward)} refunded.` : "That bounty was already closed."));
  if (closed) await board.refreshBoard(interaction.client);
}

// ---------- dispatch ----------

async function handleButton(interaction) {
  const id = interaction.customId;
  if (id === NEW_ID) return start(interaction);
  if (id === MINE_ID) return isEphemeral(interaction) ? interaction.update(minePayload(interaction.user.id)) : interaction.reply({ ...minePayload(interaction.user.id), flags: MessageFlags.Ephemeral });
  if (id.startsWith(CANCEL_PREFIX)) return handleCancel(interaction);

  const state = await ownState(interaction);
  if (!state) return;

  if (id === ABORT_ID) {
    clearState(interaction.message.id);
    return interaction.update({ content: "Bounty discarded. Nothing was taken.", embeds: [], components: [] });
  }
  const r = builder.step(id, state);
  if (r) {
    const next = setState(interaction.message.id, r.patch);
    return interaction.update(r.screen === "amount" ? builder.amountScreen(next) : builder.rewardScreen(next, r.note));
  }
  // Must be the first response: nothing networked before it.
  if (id === builder.ids.next) return interaction.showModal(detailsModal(state));
  if (id === POST_ID) {
    const problem = eligibility(interaction);
    if (problem) return interaction.update({ content: problem, embeds: [], components: [] });
    const result = quests.createBounty({ title: state.title, description: state.description, reward: state.reward, days: state.days || DEFAULT_DAYS, posterId: state.posterId });
    if (result.error) return interaction.update(builder.rewardScreen(state, `⚠️ ${result.error}`));
    clearState(interaction.message.id);
    await interaction.update({
      content: `🎯 Bounty #${result.quest.id} posted on <#${config.channels.questBoard}>. ${tokens.formatAmounts(result.quest.reward)} is held in escrow. Claims will come to your DMs.`,
      embeds: [],
      components: []
    });
    await board.refreshBoard(interaction.client);
  }
}

async function handleSelect(interaction) {
  if (interaction.customId === CANCEL_PICK_ID) return handleCancelPick(interaction);
}

async function handleModal(interaction) {
  if (interaction.customId !== DETAILS_MODAL_ID) return;
  const state = await ownState(interaction);
  if (!state) return;
  const parsed = quests.parseDetails({
    title: interaction.fields.getTextInputValue("title"),
    description: interaction.fields.getTextInputValue("description"),
    days: interaction.fields.getTextInputValue("days")
  });
  if (parsed.error) return interaction.update(builder.rewardScreen(state, `⚠️ ${parsed.error} Press Next to try again.`));
  return interaction.update(previewPayload(setState(interaction.message.id, parsed)));
}

module.exports = { PREFIX, start, minePayload, handleButton, handleSelect, handleModal, isBountyComponent: (id) => id.startsWith(PREFIX) };
