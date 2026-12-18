const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  ChannelType
} = require("discord.js");
const config = require("../../../config");
const tokens = require("../../tokens");
const orders = require("../../orders/orders");
const siteOrder = require("../../orders/siteOrder");
const site = require("../../site");
const { TYPES, getType } = require("../../orders/types");
const { isTrustedFewPlus } = require("../../permissions");
const { setState, getState, clearState } = require("../pendingState");
const { tokenButtonRows, stepperRow, stepAmount } = require("./tokens");

// /a Order. With no active order: type -> target -> (voice: minutes) ->
// reward builder -> deadline -> preview (optional board colours) -> Post.
// With one active: a panel to view who's completed it, End it, or Cancel it.
//
// Target step by type.target: "message"/"channel" pick an existing target,
// unless the type can create() its own (poll, thread), which first asks
// "Create new" or "Use existing". A new one is a pending target until Post,
// where orders.materializeTarget creates it after the order row exists, so
// no vote or reply can land before the order is live. "none" skips straight
// to the reward, "game" shows a game picker, "text" asks for the task.

const TYPE_SELECT_ID = "ab:order:type";
const CHANNEL_SELECT_ID = "ab:order:channel";
const MINUTES_SELECT_ID = "ab:order:minutes";
const DEADLINE_SELECT_ID = "ab:order:deadline";
const WHERE_SELECT_ID = "ab:order:where";
const GAME_SELECT_ID = "ab:order:game";
const FRONT_SELECT_ID = "ab:order:front";
const TARGET_MODAL_ID = "ab:order:target-modal";
const CREATE_MODAL_ID = "ab:order:create-modal";
const TASK_MODAL_ID = "ab:order:task-modal";
const SRC_NEW_ID = "ab:order:src:new";
const SRC_EXISTING_ID = "ab:order:src:existing";
const RTOKEN_PREFIX = "ab:order:rtok:";
const RSTEP_PREFIX = "ab:order:rstep:";
const RADD_ID = "ab:order:radd";
const RBACK_ID = "ab:order:rback";
const RCLEAR_ID = "ab:order:rclear";
const RNEXT_ID = "ab:order:rnext";
const POST_ID = "ab:order:post";
const ABORT_ID = "ab:order:abort";
const COMPLETERS_ID = "ab:order:completers";
const END_ID = "ab:order:end";
const CANCEL_ID = "ab:order:cancel";
const CONFIRM_PREFIX = "ab:order:confirm:";
const PANEL_ID = "ab:order:panel";

const { DEADLINES } = require("../../deadlines");

const abortButton = () => new ButtonBuilder().setCustomId(ABORT_ID).setLabel("Cancel").setStyle(ButtonStyle.Secondary);

// ---------- active order panel ----------

function panel(order, note = "") {
  const count = orders.getCompleters(order.id).length;
  return {
    content: `${note ? note + "\n\n" : ""}An order is already active (only one at a time):`,
    embeds: [orders.announcementEmbed(order).addFields({ name: "Completed so far", value: String(count) })],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(COMPLETERS_ID).setLabel("View completers").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(END_ID).setLabel("End order").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(CANCEL_ID).setLabel("Cancel order").setStyle(ButtonStyle.Danger)
      )
    ]
  };
}

// ---------- creation steps ----------

function typeStep() {
  return {
    content: "New order: what do members have to do?",
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(TYPE_SELECT_ID)
          .setPlaceholder("Order type...")
          .addOptions(TYPES.map((t) => ({ label: t.label, value: t.key })))
      ),
      new ActionRowBuilder().addComponents(abortButton())
    ]
  };
}

function rewardStep(state, note = "") {
  const hasReward = Object.values(state.reward).some((n) => n > 0);
  return {
    content: `${note ? note + "\n\n" : ""}**Reward so far:** ${hasReward ? tokens.formatAmounts(state.reward) : "nothing yet"}\n\nPick a token to add to the reward:`,
    embeds: [],
    components: [
      ...tokenButtonRows(RTOKEN_PREFIX),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(RNEXT_ID).setLabel("Next: deadline").setStyle(ButtonStyle.Success).setDisabled(!hasReward),
        new ButtonBuilder().setCustomId(RCLEAR_ID).setLabel("Clear reward").setStyle(ButtonStyle.Secondary).setDisabled(!hasReward),
        abortButton()
      )
    ]
  };
}

function rewardAmountStep(state) {
  return {
    content: `How many ${tokens.emoji(state.rtoken)} **${tokens.label(state.rtoken)}** per member?`,
    embeds: [],
    components: [
      stepperRow(RSTEP_PREFIX, state.ramount),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(RADD_ID).setLabel("Add to reward").setStyle(ButtonStyle.Success).setDisabled(state.ramount === 0),
        new ButtonBuilder().setCustomId(RBACK_ID).setLabel("Back").setStyle(ButtonStyle.Secondary)
      )
    ]
  };
}

function deadlineStep() {
  return {
    content: "Deadline?",
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(DEADLINE_SELECT_ID)
          .setPlaceholder("Deadline...")
          .addOptions(DEADLINES.map(([value, label]) => ({ label, value })))
      ),
      new ActionRowBuilder().addComponents(abortButton())
    ]
  };
}

// Faction colours the message board wears while the order runs; see lib/site.js.
// Admins see the name, the page never shows it.
const NO_FRONT = "none";
const FRONT_NAMES = { terminids: "Terminids", automatons: "Automatons", illuminate: "Illuminate" };

function frontRow(chosen) {
  const options = [{ label: "No front", value: NO_FRONT }, ...site.FRONTS.map((f) => ({ label: FRONT_NAMES[f], value: f }))];
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(FRONT_SELECT_ID)
      .setPlaceholder("Board colours...")
      .addOptions(options.map((o) => ({ ...o, default: o.value === (chosen ?? NO_FRONT) })))
  );
}

function previewStep(state) {
  const draft = { id: "new", type: state.type, target: state.target, reward: state.reward, deadline_at: null };
  const deadline = DEADLINES.find(([v]) => v === state.deadline);
  const embed = orders
    .announcementEmbed(draft)
    .setTitle("📜 New order (preview)")
    .spliceFields(1, 1, { name: "Deadline", value: deadline[2] ? `${deadline[1]} after posting` : "None" });
  return {
    content: `Preview. Post it to <#${config.channels.orders}>?${site.isConnected() ? ` It also scrolls at the top of <${site.PAGE_URL}>, which anyone can see.\nBoard colours while it runs: **${state.front ? FRONT_NAMES[state.front] : "no front"}**. The page never names the faction.` : ""}`,
    embeds: [embed],
    components: [
      // Only the website uses it, so it's left out when that isn't connected.
      ...(site.isConnected() ? [frontRow(state.front)] : []),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(POST_ID).setLabel("Post order").setStyle(ButtonStyle.Success), abortButton())
    ]
  };
}

// ---------- handlers ----------

// Main-menu entry (tier already checked by admin-button.js).
function start(interaction) {
  const active = orders.getActiveOrder();
  if (active) return interaction.update(panel(active));
  setState(interaction.message.id, { adminId: interaction.user.id, reward: {} });
  return interaction.update(typeStep());
}

async function ownState(interaction) {
  const state = getState(interaction.message.id);
  if (!state.adminId) {
    await interaction.update({ content: "This panel expired. Start again with `/a` → Order.", embeds: [], components: [] });
    return null;
  }
  if (state.adminId !== interaction.user.id) {
    await interaction.reply({ content: "This isn't your panel.", flags: MessageFlags.Ephemeral });
    return null;
  }
  return state;
}

async function handleTypeSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const type = getType(interaction.values[0]);
  setState(interaction.message.id, { type: type.key, target: null, create: null });

  if (type.create) return interaction.update(sourceStep(type));
  if (type.target === "none") return interaction.update(rewardStep(setState(interaction.message.id, { target: {} })));
  if (type.target === "game") return interaction.update(gameStep());
  if (type.target === "text") return interaction.showModal(taskModal(type));
  return existingTargetStep(interaction, type);
}

// "Create new …" or "Use existing …", for types that can make their own target.
function sourceStep(type, note = "") {
  return {
    content: `${note ? note + "\n\n" : ""}**${type.label}.** Make a new one when the order goes live (so nobody can get in early), or use one that already exists?`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(SRC_NEW_ID).setLabel(type.createLabel).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(SRC_EXISTING_ID).setLabel(type.existingLabel).setStyle(ButtonStyle.Secondary),
        abortButton()
      )
    ]
  };
}

function createModal(type) {
  return new ModalBuilder()
    .setCustomId(CREATE_MODAL_ID)
    .setTitle(type.createLabel)
    .addComponents(
      type.createFields.map((f) =>
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId(f.id)
            .setLabel(f.label)
            .setStyle(f.style === "paragraph" ? TextInputStyle.Paragraph : TextInputStyle.Short)
            .setMaxLength(f.max)
            .setRequired(f.required)
        )
      )
    );
}

function taskModal(type) {
  return new ModalBuilder()
    .setCustomId(TASK_MODAL_ID)
    .setTitle(type.label.slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("task")
          .setLabel("What do members have to do?")
          .setPlaceholder("e.g. Go for a 2 km run and post a pic in the claim note")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(type.maxTask)
          .setRequired(true)
      )
    );
}

function gameStep() {
  return {
    content: "Which game do members have to play?",
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(GAME_SELECT_ID)
          .setPlaceholder("Game...")
          // Discord caps a select at 25 options.
          .addOptions(config.gameTags.slice(0, 25).map((g) => ({ label: g.slice(0, 100), value: g.slice(0, 100) })))
      ),
      new ActionRowBuilder().addComponents(abortButton())
    ]
  };
}

// Where a new poll/thread goes; starts on the orders channel.
function whereStep(type) {
  const select = new ChannelSelectMenuBuilder()
    .setCustomId(WHERE_SELECT_ID)
    .setPlaceholder("Where should it go?")
    .addChannelTypes(...(type.createChannelTypes ?? [ChannelType.GuildText, ChannelType.GuildAnnouncement]));
  if (config.channels.orders) select.setDefaultChannels(config.channels.orders);
  return {
    content: `Where should the new ${type.key === "poll" ? "poll" : "thread"} go? It's only created when you press **Post order**.`,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(select), new ActionRowBuilder().addComponents(abortButton())]
  };
}

async function handleCreateModal(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const type = getType(state.type);
  const values = Object.fromEntries(type.createFields.map((f) => [f.id, interaction.fields.getTextInputValue(f.id)]));
  const { spec, error } = type.parseCreate(values);
  if (error) return interaction.update(sourceStep(type, `⚠️ ${error}`));
  setState(interaction.message.id, { create: spec });
  return interaction.update(whereStep(type));
}

async function handleWhereSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  if (!state.create) return interaction.update({ ...typeStep(), content: "Something went wrong with the draft. Pick the type again." });
  const target = { pending: true, channelId: interaction.channels.first().id, create: state.create };
  return interaction.update(rewardStep(setState(interaction.message.id, { target })));
}

async function handleGameSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  return interaction.update(rewardStep(setState(interaction.message.id, { target: { game: interaction.values[0] } })));
}

async function handleTaskModal(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const { target, error } = getType(state.type).parseTask(interaction.fields.getTextInputValue("task"));
  if (error) return interaction.update({ ...typeStep(), content: `${error} Pick the type again.` });
  return interaction.update(rewardStep(setState(interaction.message.id, { target })));
}

// The pick-an-existing-target screens (unchanged from before create-new existed).
function existingTargetStep(interaction, type) {
  if (type.target === "message") {
    return interaction.showModal(
      new ModalBuilder()
        .setCustomId(TARGET_MODAL_ID)
        .setTitle(type.label)
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId("link").setLabel(type.targetHint.slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(true)
          )
        )
    );
  }
  return interaction.update({
    content: `${type.label}: pick the target.`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder().setCustomId(CHANNEL_SELECT_ID).setPlaceholder(type.targetHint).addChannelTypes(...type.channelTypes)
      ),
      new ActionRowBuilder().addComponents(abortButton())
    ]
  });
}

async function handleTargetModal(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const type = getType(state.type);
  const target = type.parseTarget(interaction.fields.getTextInputValue("link"));
  if (!target) return interaction.update({ ...typeStep(), content: "That isn't a message link. Pick the type again and paste a link." });

  // Ack before fetching the message (memory: ccn-bot-ack-before-network-io).
  await interaction.deferUpdate();
  const error = await type.validate(interaction.client, target);
  if (error) return interaction.editReply({ ...typeStep(), content: `${error} Pick the type again.` });
  return interaction.editReply(rewardStep(setState(interaction.message.id, { target })));
}

async function handleChannelSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const type = getType(state.type);
  const target = { channelId: interaction.channels.first().id };
  setState(interaction.message.id, { target });

  if (type.minuteChoices) {
    return interaction.update({
      content: `How long in <#${target.channelId}>?`,
      embeds: [],
      components: [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(MINUTES_SELECT_ID)
            .setPlaceholder("Minutes...")
            .addOptions(type.minuteChoices.map((m) => ({ label: `${m} minutes`, value: String(m) })))
        ),
        new ActionRowBuilder().addComponents(abortButton())
      ]
    });
  }
  return interaction.update(rewardStep(getState(interaction.message.id)));
}

async function handleMinutesSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const target = { ...state.target, minutes: Number(interaction.values[0]) };
  return interaction.update(rewardStep(setState(interaction.message.id, { target })));
}

async function handleDeadlineSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  return interaction.update(previewStep(setState(interaction.message.id, { deadline: interaction.values[0] })));
}

async function handleFrontSelect(interaction) {
  const state = await ownState(interaction);
  if (!state) return;
  const front = interaction.values[0] === NO_FRONT ? null : interaction.values[0];
  return interaction.update(previewStep(setState(interaction.message.id, { front })));
}

async function handleButton(interaction) {
  const id = interaction.customId;

  // Active-order panel buttons don't depend on creation state.
  if (id === COMPLETERS_ID || id === END_ID || id === CANCEL_ID || id === PANEL_ID || id.startsWith(CONFIRM_PREFIX)) {
    return handlePanelButton(interaction);
  }

  const state = await ownState(interaction);
  if (!state) return;

  if (id === ABORT_ID) {
    clearState(interaction.message.id);
    return interaction.update({ content: "Order discarded.", embeds: [], components: [] });
  }
  // Both open a modal or update straight away; nothing networked first.
  if (id === SRC_NEW_ID) return interaction.showModal(createModal(getType(state.type)));
  if (id === SRC_EXISTING_ID) return existingTargetStep(interaction, getType(state.type));
  if (id.startsWith(RTOKEN_PREFIX)) return interaction.update(rewardAmountStep(setState(interaction.message.id, { rtoken: id.slice(RTOKEN_PREFIX.length), ramount: 0 })));
  if (id.startsWith(RSTEP_PREFIX)) return interaction.update(rewardAmountStep(setState(interaction.message.id, { ramount: stepAmount(state.ramount, id, RSTEP_PREFIX) })));
  if (id === RBACK_ID) return interaction.update(rewardStep(state));
  if (id === RCLEAR_ID) return interaction.update(rewardStep(setState(interaction.message.id, { reward: {} })));
  if (id === RADD_ID) {
    const reward = { ...state.reward, [state.rtoken]: (state.reward[state.rtoken] ?? 0) + state.ramount };
    return interaction.update(rewardStep(setState(interaction.message.id, { reward })));
  }
  if (id === RNEXT_ID) return interaction.update(deadlineStep());
  if (id === POST_ID) return post(interaction, state);
}

async function post(interaction, state) {
  if (!isTrustedFewPlus(interaction.member)) {
    return interaction.reply({ content: "This requires Trusted Few tier or higher.", flags: MessageFlags.Ephemeral });
  }
  await interaction.update({ content: "Posting...", embeds: [], components: [] });

  const channel = await interaction.client.channels.fetch(config.channels.orders).catch(() => null);
  if (!channel) {
    return interaction.editReply({ content: "I can't reach the orders channel. Set `channels.orders` in config.json (and restart), then try again." });
  }

  const deadlineMs = DEADLINES.find(([v]) => v === state.deadline)?.[2] || 0;
  const order = orders.createOrder({ type: state.type, target: state.target, reward: state.reward, deadlineMs, createdBy: interaction.user.id, front: state.front ?? null });
  clearState(interaction.message.id);
  if (!order) return interaction.editReply({ content: "Another order went active while you were setting this one up. Only one can run at a time." });

  // Create the poll/thread now, after the order row exists, so the very first
  // vote or reply already counts. A failure cancels the order quietly.
  const made = await orders.materializeTarget(interaction.client, order);
  if (made.error) return interaction.editReply({ content: `Order not posted: ${made.error}` });
  const live = made.order;

  const warning = await orders.startOrder(interaction.client, live);
  const sent = await orders.announce(interaction.client, live);
  const content = sent ? `Order #${live.id} posted: ${sent.url}` : `Order #${live.id} is active, but posting the announcement failed. Check my permissions in <#${config.channels.orders}>.`;
  await interaction.editReply({ content: warning ? `${content}\n⚠️ ${warning}` : content });
  return siteNote(interaction, warning ? `${content}\n⚠️ ${warning}` : content, `It's on the [website](<${site.PAGE_URL}>) too.`);
}

// The order itself is done by now; this updates the website and adds how that went.
async function siteNote(interaction, content, done) {
  const { connected, problem } = await siteOrder.sync(interaction.client);
  if (connected) return interaction.editReply({ content: `${content}\n${problem ? `⚠️ The website didn't update. ${problem} I'll keep trying.` : done}` });
}

async function handlePanelButton(interaction) {
  const id = interaction.customId;
  const active = orders.getActiveOrder();
  if (!active) return interaction.update({ content: "There's no active order anymore.", embeds: [], components: [] });

  if (id === PANEL_ID) return interaction.update(panel(active));
  if (id === COMPLETERS_ID) {
    const ids = orders.getCompleters(active.id);
    let list = ids.map((u) => `<@${u}>`).join(", ");
    if (list.length > 1800) list = list.slice(0, list.lastIndexOf(",", 1800)) + ", and more";
    return interaction.update({
      content: ids.length ? `Order #${active.id} completed by ${ids.length}: ${list}` : `Nobody has completed order #${active.id} yet.`,
      embeds: [],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(PANEL_ID).setLabel("Back").setStyle(ButtonStyle.Secondary))]
    });
  }
  if (id === END_ID || id === CANCEL_ID) {
    const action = id === END_ID ? "end" : "cancel";
    return interaction.update({
      content:
        action === "end"
          ? `End order #${active.id} now? A summary of who completed it is posted.`
          : `Cancel order #${active.id}? Members who already completed it keep their tokens.`,
      embeds: [],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(CONFIRM_PREFIX + action)
            .setLabel(action === "end" ? "Yes, end it" : "Yes, cancel it")
            .setStyle(action === "end" ? ButtonStyle.Success : ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(PANEL_ID).setLabel("Back").setStyle(ButtonStyle.Secondary)
        )
      ]
    });
  }
  if (id.startsWith(CONFIRM_PREFIX)) {
    if (!isTrustedFewPlus(interaction.member)) {
      return interaction.reply({ content: "This requires Trusted Few tier or higher.", flags: MessageFlags.Ephemeral });
    }
    const status = id.endsWith("end") ? "ended" : "cancelled";
    await interaction.update({ content: "Closing...", embeds: [], components: [] });
    const closed = await orders.endOrder(interaction.client, active.id, status, interaction.user.id);
    const content = closed ? `Order #${active.id} ${status}. Summary posted.` : "That order was already closed.";
    await interaction.editReply({ content });
    return siteNote(interaction, content, "It's off the website too.");
  }
}

const isOrderComponent = (id) => id.startsWith("ab:order:");

module.exports = {
  TYPE_SELECT_ID,
  CHANNEL_SELECT_ID,
  MINUTES_SELECT_ID,
  DEADLINE_SELECT_ID,
  TARGET_MODAL_ID,
  MODAL_IDS: [TARGET_MODAL_ID, CREATE_MODAL_ID, TASK_MODAL_ID],
  // One entry point per component kind, so admin-button.js needn't list each id.
  handleSelect(interaction) {
    const id = interaction.customId;
    if (id === TYPE_SELECT_ID) return handleTypeSelect(interaction);
    if (id === CHANNEL_SELECT_ID) return handleChannelSelect(interaction);
    if (id === MINUTES_SELECT_ID) return handleMinutesSelect(interaction);
    if (id === DEADLINE_SELECT_ID) return handleDeadlineSelect(interaction);
    if (id === WHERE_SELECT_ID) return handleWhereSelect(interaction);
    if (id === GAME_SELECT_ID) return handleGameSelect(interaction);
    if (id === FRONT_SELECT_ID) return handleFrontSelect(interaction);
  },
  handleModal(interaction) {
    const id = interaction.customId;
    if (id === TARGET_MODAL_ID) return handleTargetModal(interaction);
    if (id === CREATE_MODAL_ID) return handleCreateModal(interaction);
    if (id === TASK_MODAL_ID) return handleTaskModal(interaction);
  },
  start,
  handleTypeSelect,
  handleTargetModal,
  handleChannelSelect,
  handleMinutesSelect,
  handleDeadlineSelect,
  handleButton,
  isOrderComponent
};
