const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} = require("discord.js");
const config = require("../../../config");
const tokens = require("../../tokens");
const quests = require("../../quests/quests");
const board = require("../../quests/board");
const auto = require("../../quests/auto");
const { TYPES, getType } = require("../../orders/types");
const { isTrustedFewPlus, TIER_LABELS } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");
const { createRewardBuilder } = require("../rewardBuilder");
const { deadlineMs, deadlineLabel, deadlineSelectRow } = require("../../deadlines");

// /a Quests (Trusted Few+). Panel: what's open, New quest, Cancel one.
// New quest: details modal -> type -> target -> rank -> reward -> deadline -> preview -> Post.
//
// Types are the /a Order types (src/lib/orders/types). "Manual" completes by
// proof that Trusted Few+ approve; every other type is tracked and paid
// automatically for members who pressed Accept. Polls and threads have to
// exist already (link the poll message / pick the thread): unlike orders, a
// quest doesn't create its own.
// Cancelling a bounty here refunds its poster.

const NEW_ID = "ab:quest:new";
const MODAL_ID = "ab:quest:modal";
const TYPE_SELECT_ID = "ab:quest:type";
const GAME_SELECT_ID = "ab:quest:game";
const CHANNEL_SELECT_ID = "ab:quest:channel";
const MINUTES_SELECT_ID = "ab:quest:minutes";
const LINK_MODAL_ID = "ab:quest:link";
const LINK_BUTTON_ID = "ab:quest:linkopen";
const RANK_SELECT_ID = "ab:quest:rank";
const DEADLINE_SELECT_ID = "ab:quest:deadline";
const POST_ID = "ab:quest:post";
const ABORT_ID = "ab:quest:abort";
const PANEL_ID = "ab:quest:panel";
const CANCEL_PICK_ID = "ab:quest:cancelpick";
const CANCEL_PREFIX = "ab:quest:cancel:";

const abortButton = () => new ButtonBuilder().setCustomId(ABORT_ID).setLabel("Discard").setStyle(ButtonStyle.Secondary);

const builder = createRewardBuilder("ab:quest:", {
  nextLabel: "Next: deadline",
  header: (state) => `**New rank ${state.rank} quest:** ${state.title}\nEach member who completes it gets this reward.`,
  extraButtons: () => [abortButton()]
});

const TYPE_HINTS = {
  manual: "Members submit proof; Trusted Few+ approve it",
  poll: "Vote on an existing poll (paste its link)",
  react: "React to a message (paste its link)",
  reply: "Post in a channel or thread",
  image: "Post an image in a channel or thread",
  voice: "Spend X minutes in a voice channel",
  game: "Play a game (Discord activity)",
  checkin: "Do a check-in",
  recruit: "Bring someone new into the server"
};

const MAX_NAMES = 15;
const STATUS_MARK = { pending: " ⏳", denied: " ✖️" };

function nameList(rows) {
  const names = rows.slice(0, MAX_NAMES).map((r) => `<@${r.discord_id}>${STATUS_MARK[r.status] ?? ""}`);
  if (rows.length > MAX_NAMES) names.push(`+${rows.length - MAX_NAMES} more`);
  return names.join(", ");
}

// One block per open quest: summary line, then who's enrolled and who's done.
function questBlock(q) {
  const tag = q.kind === "quest" ? `[${q.rank}${quests.isAuto(q) ? " · auto" : ""}]` : `[Bounty by <@${q.poster_id}>]`;
  const rows = quests.enrollees(q.id);
  const onIt = rows.filter((r) => r.status !== "approved");
  const done = rows.filter((r) => r.status === "approved");
  const lines = [`**#${q.id}** ${tag} ${q.title} · ${tokens.formatAmounts(q.reward)} · ${onIt.length} on it · ${quests.pendingClaimCount(q.id)} pending`];
  lines.push(onIt.length ? `↳ Enrolled: ${nameList(onIt)}` : "↳ Nobody enrolled yet");
  if (done.length) lines.push(`↳ Done: ${nameList(done)}`);
  return lines.join("\n");
}

// Fits whole quest blocks into an embed description (4096 cap).
function boardList(open) {
  const blocks = open.map(questBlock);
  let body = "";
  for (let i = 0; i < blocks.length; i++) {
    const next = (body ? body + "\n\n" : "") + blocks[i];
    if (next.length > 3900) return `${body}\n\n…and ${blocks.length - i} more.`;
    body = next;
  }
  return body;
}

function panel(note = "") {
  const open = quests.listOpen();
  const components = [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(NEW_ID).setLabel("New quest").setStyle(ButtonStyle.Success))];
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
  const list = new EmbedBuilder()
    .setColor(0xc9a227)
    .setDescription(open.length ? boardList(open) : "Nothing open right now.")
    .setFooter({ text: "⏳ proof pending review · ✖️ proof denied (can resubmit)" });
  return {
    content: `${note ? note + "\n\n" : ""}**Quest board** (<#${config.channels.questBoard}>)\nProof for manual quests lands in <#${config.channels.adminAlerts}> for Trusted Few+ to review.`,
    embeds: [list],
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
      row("description", "Briefing: what's the quest?", TextInputStyle.Paragraph, quests.MAX_DESCRIPTION, true, "For manual quests, also say what counts as proof")
    );
}

const stepScreen = (content, rows) => ({ content, embeds: [], components: [...rows, new ActionRowBuilder().addComponents(abortButton())] });

function typeStep(state, note = "") {
  return stepScreen(`${note ? note + "\n\n" : ""}**${state.title}**\nHow is it completed?`, [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(TYPE_SELECT_ID)
        .setPlaceholder("Quest type…")
        .addOptions(TYPES.map((t) => ({ label: t.label.slice(0, 100), description: (TYPE_HINTS[t.key] ?? "").slice(0, 100) || undefined, value: t.key })))
    )
  ]);
}

function gameStep() {
  return stepScreen("Which game do members have to play?", [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(GAME_SELECT_ID)
        .setPlaceholder("Game…")
        // Discord caps a select at 25 options.
        .addOptions(config.gameTags.slice(0, 25).map((g) => ({ label: g.slice(0, 100), value: g.slice(0, 100) })))
    )
  ]);
}

function channelStep(type) {
  return stepScreen(`${type.label}: pick the channel.`, [
    new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder().setCustomId(CHANNEL_SELECT_ID).setPlaceholder(type.targetHint ?? "Channel…").addChannelTypes(...type.channelTypes)
    )
  ]);
}

function minutesStep(type, channelId) {
  return stepScreen(`How long in <#${channelId}>?`, [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(MINUTES_SELECT_ID)
        .setPlaceholder("Minutes…")
        .addOptions(type.minuteChoices.map((m) => ({ label: `${m} minutes`, value: String(m) })))
    )
  ]);
}

// A modal can't open straight from a select, so message types get a button.
function linkStep(type, note = "") {
  return stepScreen(`${note ? note + "\n\n" : ""}${type.label}: paste the message link.`, [
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(LINK_BUTTON_ID).setLabel("Paste message link").setStyle(ButtonStyle.Primary))
  ]);
}

function linkModal(type) {
  return new ModalBuilder()
    .setCustomId(LINK_MODAL_ID)
    .setTitle(type.label.slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("link").setLabel(type.targetHint.slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(true))
    );
}

function rankStep(state) {
  const how = state.type === "manual" ? "completed by proof" : getType(state.type).describe(state.target);
  return stepScreen(`**${state.title}**\n${how}\n\nWhat rank is it? The rank decides who can take it.`, [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(RANK_SELECT_ID)
        .setPlaceholder("Rank…")
        .addOptions(quests.RANKS.map((r) => ({ label: `Rank ${r}`, description: `${TIER_LABELS[quests.rankTier(r)]} and up`, value: r })))
    )
  ]);
}

function deadlineStep() {
  return stepScreen("Deadline?", [deadlineSelectRow(DEADLINE_SELECT_ID)]);
}

function preview(state) {
  const embed = new EmbedBuilder()
    .setColor(0xc9a227)
    .setTitle(`📜 Rank ${state.rank} quest: ${state.title}`.slice(0, 256))
    .setDescription(state.description);
  if (state.type !== "manual") embed.addFields({ name: "⚙️ Auto-tracked", value: getType(state.type).describe(state.target) });
  embed.addFields(
    { name: "Reward (each)", value: tokens.formatAmounts(state.reward), inline: true },
    { name: "Deadline", value: deadlineMs(state.deadline) ? `${deadlineLabel(state.deadline)} after posting` : "None", inline: true },
    { name: "Who can take it", value: `${TIER_LABELS[quests.rankTier(state.rank)]} and up`, inline: true }
  );
  return {
    content: `Preview. Post it to <#${config.channels.questBoard}>? Members press **Accept**, then ${state.type === "manual" ? "submit proof" : "it's tracked automatically"}.`,
    embeds: [embed],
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
  if (id === LINK_BUTTON_ID) return interaction.showModal(linkModal(getType(state.type)));
  const r = builder.step(id, state);
  if (r) {
    const next = setState(interaction.message.id, r.patch);
    return interaction.update(r.screen === "amount" ? builder.amountScreen(next) : builder.rewardScreen(next, r.note));
  }
  if (id === builder.ids.next) return interaction.update(deadlineStep());
  if (id === POST_ID) {
    const quest = quests.createQuest({ ...state, deadlineMs: deadlineMs(state.deadline), posterId: interaction.user.id });
    clearState(interaction.message.id);
    await interaction.update(panel(`📜 Quest #${quest.id} posted.`));
    const warning = await auto.startQuest(interaction.client, quest);
    if (warning) await interaction.editReply(panel(`📜 Quest #${quest.id} posted.\n⚠️ ${warning}`));
    await board.refreshBoard(interaction.client);
  }
}

async function handleTypeSelect(interaction, state) {
  const type = getType(interaction.values[0]);
  const id = interaction.message.id;
  setState(id, { type: type.key, target: {} });
  if (type.target === "text") return interaction.update(rankStep(setState(id, { target: { task: state.description } })));
  if (type.target === "none") return interaction.update(rankStep(getState(id)));
  if (type.target === "game") return interaction.update(gameStep());
  if (type.target === "channel") return interaction.update(channelStep(type));
  if (type.target === "message") return interaction.update(linkStep(type));
  return interaction.update(typeStep(state, "That type isn't supported for quests yet."));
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

  const state = await ownState(interaction);
  if (!state) return;
  const msgId = interaction.message.id;
  if (id === TYPE_SELECT_ID) return handleTypeSelect(interaction, state);
  if (id === GAME_SELECT_ID) return interaction.update(rankStep(setState(msgId, { target: { game: interaction.values[0] } })));
  if (id === CHANNEL_SELECT_ID) {
    const type = getType(state.type);
    const channelId = interaction.channels.first().id;
    const next = setState(msgId, { target: { channelId } });
    return interaction.update(type.minuteChoices ? minutesStep(type, channelId) : rankStep(next));
  }
  if (id === MINUTES_SELECT_ID) return interaction.update(rankStep(setState(msgId, { target: { ...state.target, minutes: Number(interaction.values[0]) } })));
  if (id === RANK_SELECT_ID) return interaction.update(builder.rewardScreen(setState(msgId, { rank: interaction.values[0] })));
  if (id === DEADLINE_SELECT_ID) return interaction.update(preview(setState(msgId, { deadline: interaction.values[0] })));
}

async function handleModal(interaction) {
  const state = await ownState(interaction);
  if (!state) return;

  if (interaction.customId === LINK_MODAL_ID) {
    const type = getType(state.type);
    const target = type.parseTarget(interaction.fields.getTextInputValue("link"));
    if (!target) return interaction.update(linkStep(type, "⚠️ That isn't a message link."));
    // Ack before fetching the message (memory: ccn-bot-ack-before-network-io).
    await interaction.deferUpdate();
    const error = await type.validate(interaction.client, target);
    if (error) return interaction.editReply(linkStep(type, `⚠️ ${error}`));
    return interaction.editReply(rankStep(setState(interaction.message.id, { target })));
  }

  const parsed = quests.parseDetails({
    title: interaction.fields.getTextInputValue("title"),
    description: interaction.fields.getTextInputValue("description")
  });
  if (parsed.error) return interaction.update(panel(`⚠️ ${parsed.error}`));
  return interaction.update(typeStep(setState(interaction.message.id, parsed)));
}

module.exports = {
  MODAL_IDS: [MODAL_ID, LINK_MODAL_ID],
  start,
  handleButton,
  handleSelect,
  handleModal,
  isQuestComponent: (id) => id.startsWith("ab:quest:")
};
