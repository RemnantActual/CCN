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
const config = require("../../../config");
const tokens = require("../../tokens");
const quests = require("../../quests/quests");
const board = require("../../quests/board");
const { isTrustedFewPlus, TIER_LABELS } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");
const { createRewardBuilder } = require("../rewardBuilder");

// /a Quests (Trusted Few+). Panel: what's open, New quest, Cancel one.
// New quest: details modal -> rank -> reward builder -> preview -> Post.
// Cancelling a bounty here refunds its poster.

const NEW_ID = "ab:quest:new";
const MODAL_ID = "ab:quest:modal";
const RANK_SELECT_ID = "ab:quest:rank";
const POST_ID = "ab:quest:post";
const ABORT_ID = "ab:quest:abort";
const PANEL_ID = "ab:quest:panel";
const CANCEL_PICK_ID = "ab:quest:cancelpick";
const CANCEL_PREFIX = "ab:quest:cancel:";

const abortButton = () => new ButtonBuilder().setCustomId(ABORT_ID).setLabel("Discard").setStyle(ButtonStyle.Secondary);

const builder = createRewardBuilder("ab:quest:", {
  nextLabel: "Next: preview",
  header: (state) => `**New rank ${state.rank} quest:** ${state.title}\nEach member whose proof is approved gets this reward.`,
  extraButtons: () => [abortButton()]
});

function panel(note = "") {
  const open = quests.listOpen();
  const lines = open.map(
    (q) => `**#${q.id}** ${q.kind === "quest" ? `[${q.rank}]` : `[Bounty by <@${q.poster_id}>]`} ${q.title} · ${tokens.formatAmounts(q.reward)} · ${quests.pendingClaimCount(q.id)} pending`
  );
  const components = [
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(NEW_ID).setLabel("New quest").setStyle(ButtonStyle.Success))
  ];
  if (open.length) {
    components.unshift(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(CANCEL_PICK_ID)
          .setPlaceholder("Cancel a quest or bounty…")
          .addOptions(open.slice(0, 25).map((q) => ({ label: `#${q.id} ${q.title}`.slice(0, 100), value: String(q.id) })))
      )
    );
  }
  const body = open.length ? lines.join("\n").slice(0, 1700) : "Nothing open right now.";
  return {
    content: `${note ? note + "\n\n" : ""}**Quest board** (<#${config.channels.questBoard}>)\n${body}\n\nClaims on quests land in <#${config.channels.adminAlerts}> for Trusted Few+ to review.`,
    embeds: [],
    components,
    allowedMentions: { parse: [] }
  };
}

function start(interaction) {
  return interaction.update(panel());
}

function detailsModal() {
  const row = (id, label, style, max, required, placeholder) =>
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required).setPlaceholder(placeholder)
    );
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle("New quest")
    .addComponents(
      row("title", "Title", TextInputStyle.Short, quests.MAX_TITLE, true, "e.g. Touch grass"),
      row("description", "What do members have to do?", TextInputStyle.Paragraph, quests.MAX_DESCRIPTION, true, "And what counts as proof"),
      row("days", `Days open (1-${quests.MAX_DAYS}, blank = no deadline)`, TextInputStyle.Short, 2, false, "7")
    );
}

function rankStep(state) {
  return {
    content: `**${state.title}**\nWhat rank is it? The rank decides who can take it.`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(RANK_SELECT_ID)
          .setPlaceholder("Rank…")
          .addOptions(quests.RANKS.map((r) => ({ label: `Rank ${r}`, description: `${TIER_LABELS[quests.rankTier(r)]} and up`, value: r })))
      ),
      new ActionRowBuilder().addComponents(abortButton())
    ]
  };
}

function preview(state) {
  return {
    content: `Preview. Post it to <#${config.channels.questBoard}>?`,
    embeds: [
      new EmbedBuilder()
        .setColor(0xc9a227)
        .setTitle(`📜 Rank ${state.rank} quest: ${state.title}`)
        .setDescription(state.description)
        .addFields(
          { name: "Reward (each)", value: tokens.formatAmounts(state.reward), inline: true },
          { name: "Open for", value: state.days ? `${state.days} day${state.days === 1 ? "" : "s"}` : "No deadline", inline: true },
          { name: "Who can take it", value: `${TIER_LABELS[quests.rankTier(state.rank)]} and up`, inline: true }
        )
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(POST_ID).setLabel("Post quest").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(builder.ids.back).setLabel("Edit reward").setStyle(ButtonStyle.Secondary),
        abortButton()
      )
    ]
  };
}

async function ownState(interaction) {
  const state = getState(interaction.message.id);
  if (!state.adminId) {
    await interaction.update({ content: "This panel expired. Start again with `/a` → Quests.", embeds: [], components: [] });
    return null;
  }
  if (state.adminId !== interaction.user.id) {
    await interaction.reply({ content: "This isn't your panel.", flags: MessageFlags.Ephemeral });
    return null;
  }
  return state;
}

const denyTier = (interaction) => interaction.reply({ content: "This requires Trusted Few tier or higher.", flags: MessageFlags.Ephemeral });

async function handleButton(interaction) {
  const id = interaction.customId;
  if (!isTrustedFewPlus(interaction.member)) return denyTier(interaction);

  if (id === PANEL_ID) return interaction.update(panel());
  if (id === NEW_ID) {
    setState(interaction.message.id, { adminId: interaction.user.id, reward: {} });
    // Must be the first response: nothing networked before it.
    return interaction.showModal(detailsModal());
  }
  if (id.startsWith(CANCEL_PREFIX)) {
    const questId = Number(id.slice(CANCEL_PREFIX.length));
    const closed = quests.cancel(questId, interaction.user.id);
    await interaction.update(panel(closed ? `#${questId} cancelled${closed.kind === "bounty" ? " and its poster refunded" : ""}.` : "That one was already closed."));
    if (closed) {
      await board.refreshBoard(interaction.client);
      if (closed.kind === "bounty") {
        const poster = await interaction.client.users.fetch(closed.poster_id).catch(() => null);
        await poster?.send(`Your bounty **#${closed.id} · ${closed.title}** was cancelled by an admin. Your ${tokens.formatAmounts(closed.reward)} came back to you.`).catch(() => {});
      }
    }
    return;
  }

  const state = await ownState(interaction);
  if (!state) return;

  if (id === ABORT_ID) {
    clearState(interaction.message.id);
    return interaction.update(panel("Quest discarded."));
  }
  const r = builder.step(id, state);
  if (r) {
    const next = setState(interaction.message.id, r.patch);
    return interaction.update(r.screen === "amount" ? builder.amountScreen(next) : builder.rewardScreen(next, r.note));
  }
  if (id === builder.ids.next) return interaction.update(preview(state));
  if (id === POST_ID) {
    const quest = quests.createQuest({ ...state, posterId: interaction.user.id });
    clearState(interaction.message.id);
    await interaction.update(panel(`📜 Quest #${quest.id} posted.`));
    await board.refreshBoard(interaction.client);
  }
}

async function handleSelect(interaction) {
  const id = interaction.customId;
  if (!isTrustedFewPlus(interaction.member)) return denyTier(interaction);

  if (id === CANCEL_PICK_ID) {
    const quest = quests.getQuest(Number(interaction.values[0]));
    if (!quest || quest.status !== "open") return interaction.update(panel("That one is already closed."));
    return interaction.update({
      content: `Cancel #${quest.id} · **${quest.title}**?${quest.kind === "bounty" ? ` The poster <@${quest.poster_id}> gets their ${tokens.formatAmounts(quest.reward)} back.` : " Members already paid keep their tokens."}`,
      embeds: [],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(CANCEL_PREFIX + quest.id).setLabel("Yes, cancel it").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(PANEL_ID).setLabel("Back").setStyle(ButtonStyle.Secondary)
        )
      ],
      allowedMentions: { parse: [] }
    });
  }
  if (id === RANK_SELECT_ID) {
    const state = await ownState(interaction);
    if (!state) return;
    return interaction.update(builder.rewardScreen(setState(interaction.message.id, { rank: interaction.values[0] })));
  }
}

async function handleModal(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const parsed = quests.parseDetails({
    title: interaction.fields.getTextInputValue("title"),
    description: interaction.fields.getTextInputValue("description"),
    days: interaction.fields.getTextInputValue("days")
  });
  if (parsed.error) return interaction.update(panel(`⚠️ ${parsed.error}`));
  return interaction.update(rankStep(setState(interaction.message.id, parsed)));
}

module.exports = {
  MODAL_IDS: [MODAL_ID],
  start,
  handleButton,
  handleSelect,
  handleModal,
  isQuestComponent: (id) => id.startsWith("ab:quest:")
};
