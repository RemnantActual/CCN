const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags
} = require("discord.js");
const db = require("../../../db/db");
const { isCouncil } = require("../../permissions");
const { PRIORITY_META, taskEmbed } = require("../../embeds");
const { discordTimestamp } = require("../../time");
const { setState, getState, clearState } = require("../pendingState");

// Dual-scoped like admin/poke.js: a hub-launched creation flow (below, under
// "mn:task:...") plus long-lived standalone buttons that live on in the task
// thread indefinitely (further below, under the "task:" prefix, routed
// directly at the top level of interactionCreate.js rather than through any
// hub — a task can outlive the /menu flow that created it by weeks).
const USER_SELECT_ID = "mn:task:user";
const SOLO_BUTTON_ID = "mn:task:solo";
const MODAL_ID = "mn:task:modal";

const PRIORITY_ORDER = Object.keys(PRIORITY_META); // ["notice", "alert", "high_priority_alert", "critical"]
const PRIORITY_BUTTON_STYLES = {
  notice: ButtonStyle.Secondary,
  alert: ButtonStyle.Primary,
  high_priority_alert: ButtonStyle.Primary,
  critical: ButtonStyle.Danger
};

// Duration presets for the optional reminder timer — a dropdown of fixed
// choices rather than free-text, matching this bot's established preference
// (see menu/timestamp.js) for picking over typing wherever possible. Values
// are minutes, as strings (select menu option values are always strings).
const REMINDER_OPTIONS = [
  { label: "15 minutes", minutes: 15 },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "2 hours", minutes: 120 },
  { label: "4 hours", minutes: 240 },
  { label: "8 hours", minutes: 480 },
  { label: "12 hours", minutes: 720 },
  { label: "1 day", minutes: 1440 },
  { label: "3 days", minutes: 4320 },
  { label: "7 days", minutes: 10080 }
];

// ---------- creation flow ----------

function components() {
  return [
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId(USER_SELECT_ID)
        .setPlaceholder("Select other participants...")
        .setMinValues(1)
        .setMaxValues(25)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(SOLO_BUTTON_ID).setLabel("Just me — no other participants").setStyle(ButtonStyle.Secondary)
    )
  ];
}

async function start(interaction) {
  return interaction.update({ content: "Who else is this task for?", components: components() });
}

function buildDetailsModal() {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle("New Task")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("title")
          .setLabel("Title")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(100) // this becomes the thread name, which Discord caps at 100 chars
          .setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("description")
          .setLabel("Description (optional)")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(false)
      )
    );
}

function handleUserSelect(interaction) {
  const participantIds = [...interaction.users.keys()];
  setState(interaction.message.id, { participantIds });
  return interaction.showModal(buildDetailsModal());
}

function handleSoloButton(interaction) {
  setState(interaction.message.id, { participantIds: [] });
  return interaction.showModal(buildDetailsModal());
}

function priorityComponents(taskId) {
  const priorityButtons = PRIORITY_ORDER.map((level) =>
    new ButtonBuilder()
      .setCustomId(`task:priority:${taskId}:${level}`)
      .setLabel(PRIORITY_META[level].label)
      .setStyle(PRIORITY_BUTTON_STYLES[level])
  );
  return [
    // Row 1 is already at Discord's 5-buttons-per-row cap (4 priority levels
    // + Mark Complete) — Set Reminder needs its own second row.
    new ActionRowBuilder().addComponents(
      ...priorityButtons,
      new ButtonBuilder().setCustomId(`task:complete:${taskId}`).setLabel("Mark Complete").setStyle(ButtonStyle.Success)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`task:reminder:${taskId}`).setLabel("⏰ Set Reminder").setStyle(ButtonStyle.Secondary)
    )
  ];
}

async function handleModalSubmit(interaction) {
  const { participantIds } = getState(interaction.message.id);
  clearState(interaction.message.id);

  if (!participantIds) {
    return interaction.update({ content: "Something went wrong — start over with `/m`.", components: [] });
  }

  const channel = interaction.channel;

  // Guard chain — checked before ever calling .threads.create(), not just
  // wrapped in .catch(): calling it on a ThreadChannel (channel.isThread())
  // throws synchronously rather than rejecting, and a DM channel has no
  // .threads manager at all.
  if (!interaction.inGuild()) {
    return interaction.update({ content: "Tasks can only be created in a server channel, not a DM.", components: [] });
  }
  if (channel.isThread()) {
    return interaction.update({
      content: "Tasks can't be created from inside another thread — run `/m` in a regular channel.",
      components: []
    });
  }
  if (channel.type !== ChannelType.GuildText) {
    return interaction.update({ content: "Tasks can only be created in a standard text channel.", components: [] });
  }
  const botMember = channel.guild.members.me;
  if (botMember && !channel.permissionsFor(botMember).has(PermissionFlagsBits.CreatePrivateThreads)) {
    return interaction.update({
      content: 'I don\'t have permission to create private threads in this channel — ask an admin to grant "Create Private Threads" here.',
      components: []
    });
  }

  const title = interaction.fields.getTextInputValue("title").trim();
  const description = interaction.fields.getTextInputValue("description").trim() || null;
  if (!title) {
    return interaction.update({ content: "Title can't be empty.", components: [] });
  }

  await interaction.update({ content: "Creating task thread...", components: [] });

  const thread = await channel.threads
    .create({
      name: title.slice(0, 100),
      type: ChannelType.PrivateThread,
      reason: `Task created by ${interaction.user.tag}`
    })
    .catch((err) => {
      console.log(`Task: failed to create thread: ${err.message}`);
      return null;
    });

  if (!thread) {
    return interaction.editReply({ content: "Couldn't create the task thread — check my permissions in this channel and try again." });
  }

  const allParticipants = [...new Set([interaction.user.id, ...participantIds])];
  await Promise.all(allParticipants.map((id) => thread.members.add(id).catch(() => {})));

  const info = db
    .prepare(
      `INSERT INTO tasks (thread_id, parent_channel_id, creator_id, title, description, participant_ids)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(thread.id, channel.id, interaction.user.id, title, description, JSON.stringify(participantIds));

  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(info.lastInsertRowid);

  const summaryMessage = await thread
    .send({ embeds: [taskEmbed(task)], components: priorityComponents(task.id) })
    .catch((err) => {
      console.log(`Task: failed to post summary message for task ${task.id}: ${err.message}`);
      return null;
    });

  if (summaryMessage) {
    db.prepare("UPDATE tasks SET message_id = ? WHERE id = ?").run(summaryMessage.id, task.id);
  }

  await interaction.editReply({ content: `Task created: ${thread}` });
}

// ---------- long-lived buttons (live on the task thread indefinitely) ----------

function creatorOrCouncil(interaction, task) {
  return interaction.user.id === task.creator_id || isCouncil(interaction.member);
}

async function handlePriorityButton(interaction) {
  const [, , taskId, level] = interaction.customId.split(":");
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);

  if (!task) {
    return interaction.reply({ content: "This task no longer exists.", flags: MessageFlags.Ephemeral });
  }
  if (!creatorOrCouncil(interaction, task)) {
    return interaction.reply({ content: "Only the task's creator (or Council) can change its priority.", flags: MessageFlags.Ephemeral });
  }

  db.prepare("UPDATE tasks SET priority = ?, updated_at = datetime('now') WHERE id = ?").run(level, taskId);
  const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  const meta = PRIORITY_META[level];

  await interaction.update({ embeds: [taskEmbed(updated)], components: priorityComponents(taskId) });

  // Only ping everyone for the two more urgent levels — routine updates
  // (Notice/Alert) still show in the edited summary embed either way, no
  // need to also interrupt everyone's notifications for those.
  const participantIds = JSON.parse(updated.participant_ids || "[]");
  const shouldMention = level === "high_priority_alert" || level === "critical";
  const mentions = shouldMention && participantIds.length > 0 ? ` ${participantIds.map((id) => `<@${id}>`).join(" ")}` : "";

  await interaction.channel
    .send({
      content: `${meta.emoji} Priority set to **${meta.label}** by ${interaction.user}.${mentions}`,
      allowedMentions: { users: shouldMention ? participantIds : [] }
    })
    .catch(() => {});
}

async function handleCompleteButton(interaction) {
  const taskId = interaction.customId.split(":")[2];
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);

  if (!task) {
    return interaction.reply({ content: "This task no longer exists.", flags: MessageFlags.Ephemeral });
  }
  if (!creatorOrCouncil(interaction, task)) {
    return interaction.reply({ content: "Only the task's creator (or Council) can mark it complete.", flags: MessageFlags.Ephemeral });
  }

  // Fresh ephemeral reply, not an edit to the shared summary message — the
  // summary is visible to every participant, so flashing a confirm prompt
  // there would show everyone the creator's in-progress decision, and if
  // they never click either button it'd be stuck (this doesn't go through
  // pendingState's TTL the way the creation flow does).
  return interaction.reply({
    content: `Mark **${task.title}** complete? This deletes the thread and cannot be undone.`,
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`task:complete:confirm:${taskId}`).setLabel("Confirm — delete thread").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`task:complete:cancel:${taskId}`).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
      )
    ],
    flags: MessageFlags.Ephemeral
  });
}

async function handleCompleteConfirm(interaction) {
  const taskId = interaction.customId.split(":")[3];
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);

  if (!task) {
    return interaction.update({ content: "This task no longer exists (maybe already completed).", components: [] });
  }

  await interaction.update({ content: "Completing task...", components: [] });

  const thread = await interaction.client.channels.fetch(task.thread_id).catch(() => null);
  const deleted = thread
    ? await thread
        .delete(`Task marked complete by ${interaction.user.tag}`)
        .then(() => true)
        .catch(() => false)
    : true; // thread already gone -- nothing left to clean up on the Discord side

  if (!deleted) {
    return interaction.editReply({ content: "Couldn't delete the thread (check my permissions there) — the task is still open." });
  }

  db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
  // The confirm prompt lives inside the thread that was just deleted, so this
  // edit normally 404s (Unknown Message) — nothing left to show it in.
  await interaction.editReply({ content: `**${task.title}** marked complete. Thread deleted.` }).catch(() => {});
}

async function handleCompleteCancel(interaction) {
  await interaction.update({ content: "Cancelled — task is still open.", components: [] });
}

// ---------- reminder (optional, creator/Council only, one-shot) ----------

function reminderPickerComponents(taskId, hasActiveReminder) {
  const rows = [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`task:reminder:select:${taskId}`)
        .setPlaceholder("Remind everyone in...")
        .addOptions(REMINDER_OPTIONS.map((opt) => ({ label: opt.label, value: String(opt.minutes) })))
    )
  ];
  if (hasActiveReminder) {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`task:reminder:cancel:${taskId}`).setLabel("Cancel reminder").setStyle(ButtonStyle.Danger)
      )
    );
  }
  return rows;
}

async function handleReminderButton(interaction) {
  const taskId = interaction.customId.split(":")[2];
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);

  if (!task) {
    return interaction.reply({ content: "This task no longer exists.", flags: MessageFlags.Ephemeral });
  }
  if (!creatorOrCouncil(interaction, task)) {
    return interaction.reply({ content: "Only the task's creator (or Council) can set a reminder.", flags: MessageFlags.Ephemeral });
  }

  const hasActiveReminder = Boolean(task.reminder_at);
  const status = hasActiveReminder
    ? `A reminder is currently set for ${discordTimestamp(task.reminder_at)}. Pick a new time to replace it, or cancel it below.`
    : "No reminder is set. This is optional — pick a time below, or leave it alone.";

  // Fresh ephemeral reply, same reasoning as Mark Complete above: this is a
  // private prompt to whoever clicked, not an edit to the shared summary.
  return interaction.reply({
    content: status,
    components: reminderPickerComponents(taskId, hasActiveReminder),
    flags: MessageFlags.Ephemeral
  });
}

async function handleReminderSelect(interaction) {
  const taskId = interaction.customId.split(":")[3];
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);

  if (!task) {
    return interaction.update({ content: "This task no longer exists.", components: [] });
  }
  if (!creatorOrCouncil(interaction, task)) {
    return interaction.update({ content: "Only the task's creator (or Council) can set a reminder.", components: [] });
  }

  const minutes = parseInt(interaction.values[0], 10);
  db.prepare(
    `UPDATE tasks SET reminder_at = datetime('now', '+' || ? || ' minutes'), updated_at = datetime('now') WHERE id = ?`
  ).run(minutes, taskId);

  const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  await interaction.update({
    content: `⏰ Reminder set for ${discordTimestamp(updated.reminder_at)} (${discordTimestamp(updated.reminder_at, "f")}). Everyone on the task will be pinged in-thread when it fires.`,
    components: []
  });

  // Reflect the new reminder on the shared summary embed too, so
  // participants can see one is scheduled without asking the creator.
  const thread = await interaction.client.channels.fetch(task.thread_id).catch(() => null);
  if (thread && task.message_id) {
    const summary = await thread.messages.fetch(task.message_id).catch(() => null);
    if (summary) await summary.edit({ embeds: [taskEmbed(updated)] }).catch(() => {});
  }
}

async function handleReminderCancel(interaction) {
  const taskId = interaction.customId.split(":")[3];
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);

  if (!task) {
    return interaction.update({ content: "This task no longer exists.", components: [] });
  }
  if (!creatorOrCouncil(interaction, task)) {
    return interaction.update({ content: "Only the task's creator (or Council) can cancel a reminder.", components: [] });
  }

  db.prepare("UPDATE tasks SET reminder_at = NULL, updated_at = datetime('now') WHERE id = ?").run(taskId);
  await interaction.update({ content: "Reminder cancelled.", components: [] });

  const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  const thread = await interaction.client.channels.fetch(task.thread_id).catch(() => null);
  if (thread && task.message_id) {
    const summary = await thread.messages.fetch(task.message_id).catch(() => null);
    if (summary) await summary.edit({ embeds: [taskEmbed(updated)] }).catch(() => {});
  }
}

module.exports = {
  USER_SELECT_ID,
  SOLO_BUTTON_ID,
  MODAL_ID,
  components,
  start,
  handleUserSelect,
  handleSoloButton,
  handleModalSubmit,
  handlePriorityButton,
  handleCompleteButton,
  handleCompleteConfirm,
  handleCompleteCancel,
  handleReminderButton,
  handleReminderSelect,
  handleReminderCancel
};
