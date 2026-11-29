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
const db = require("../../db/db");
const config = require("../../config");
const tokens = require("../tokens");
const quests = require("./quests");
const auto = require("./auto");
const { discordTimestamp } = require("../time");
const { TIER_LABELS } = require("../permissions");

// The public quest board: one message in config.channels.questBoard, edited
// in place whenever anything opens or closes, plus the long-lived "qst:"
// components on it and on claim reviews. Every id carries what it needs
// (quest id, member id), so these keep working across restarts.
//
//   qst:pick                     select on the board -> ephemeral detail
//   qst:accept:<id>, qst:drop:<id>  take a quest on, or give it back
//   qst:claim:<id>               "Submit proof" -> modal qst:claimmodal:<id>
//   qst:mine                     My quest list: what you've accepted
//   qst:addlist -> qst:addpick   Add to quest list: accept several at once
//   qst:approve|deny:<id>:<user> review buttons (adminAlerts, or the poster's DM)
//   qst:b:*                      bounty posting / My bounties (bountyFlow.js)

const PICK_ID = "qst:pick";
const CLAIM_PREFIX = "qst:claim:";
const CLAIM_MODAL_PREFIX = "qst:claimmodal:";
const APPROVE_PREFIX = "qst:approve:";
const DENY_PREFIX = "qst:deny:";
const ACCEPT_PREFIX = "qst:accept:";
const DROP_PREFIX = "qst:drop:";
const MY_QUESTS_ID = "qst:mine";
const ADD_LIST_ID = "qst:addlist";
const ADD_PICK_ID = "qst:addpick";
const NEW_BOUNTY_ID = "qst:b:new";
const MY_BOUNTIES_ID = "qst:b:mine";

const QUEST_COLOR = 0xc9a227;
const BOUNTY_COLOR = 0xb33a3a;

const clip = (text, n) => (text.length > n ? text.slice(0, n - 1) + "…" : text);
const deadlineText = (q) => (q.deadline_at ? `ends ${discordTimestamp(q.deadline_at, "R")}` : "no deadline");

function questLine(q) {
  const auto = quests.isAuto(q) ? " · ⚙️ auto-tracked" : "";
  return `**#${q.id} · ${q.title}**\n${tokens.formatAmounts(q.reward)} · ${deadlineText(q)}${auto} · ${quests.takerCount(q.id)} on it · ${quests.completerCount(q.id)} done`;
}
function bountyLine(q) {
  return `**#${q.id} · ${q.title}** — posted by <@${q.poster_id}>\n${tokens.formatAmounts(q.reward)} · ${deadlineText(q)}`;
}

// Joins lines until the embed description limit, then says how many are left.
function fitLines(lines, empty) {
  if (!lines.length) return empty;
  const out = [];
  let length = 0;
  for (let i = 0; i < lines.length; i++) {
    if (length + lines[i].length + 2 > 3900) {
      out.push(`_…and ${lines.length - i} more. Use the picker below to see them._`);
      break;
    }
    out.push(lines[i]);
    length += lines[i].length + 2;
  }
  return out.join("\n\n");
}

function boardPayload() {
  const open = quests.listOpen();
  const questList = open.filter((q) => q.kind === "quest");
  const bountyList = open.filter((q) => q.kind === "bounty");

  const questLines = [];
  for (const rank of quests.RANKS) {
    const inRank = questList.filter((q) => q.rank === rank);
    if (!inRank.length) continue;
    questLines.push(`__**Rank ${rank}**__ · ${TIER_LABELS[quests.rankTier(rank)]}+`, ...inRank.map(questLine));
  }

  const embeds = [
    new EmbedBuilder()
      .setColor(QUEST_COLOR)
      .setTitle("📜 Quest Board")
      .setDescription(fitLines(questLines, "_No quests posted right now. Check back soon._")),
    new EmbedBuilder()
      .setColor(BOUNTY_COLOR)
      .setTitle("🎯 Bounties")
      .setDescription(fitLines(bountyList.map(bountyLine), "_No open bounties. Post one with the button below._"))
      .setFooter({ text: "Pick one below, press Accept, then complete it. Auto-tracked quests pay as soon as you do them." })
  ];

  const components = [];
  if (open.length) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(PICK_ID)
          .setPlaceholder("Pick a quest or bounty…")
          // Discord caps a select at 25 options.
          .addOptions(
            open.slice(0, 25).map((q) => ({
              label: clip(`#${q.id} ${q.kind === "quest" ? `[${q.rank}]` : "[Bounty]"} ${q.title}`, 100),
              description: clip(q.description.replace(/\s+/g, " "), 100),
              value: String(q.id)
            }))
          )
      )
    );
  }
  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(ADD_LIST_ID).setLabel("Add to quest list").setEmoji("➕").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(MY_QUESTS_ID).setLabel("My quest list").setEmoji("📜").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(NEW_BOUNTY_ID).setLabel("Post a bounty").setEmoji("🎯").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(MY_BOUNTIES_ID).setLabel("My bounties").setStyle(ButtonStyle.Secondary)
    )
  );
  return { content: "", embeds, components, allowedMentions: { parse: [] } };
}

// Serialized, so two quick changes can't both find the board missing and
// each post a new one.
let chain = Promise.resolve();
function refreshBoard(client) {
  chain = chain.then(() => doRefresh(client)).catch((err) => console.error("Quest board refresh failed:", err));
  return chain;
}

async function doRefresh(client) {
  if (!config.channels.questBoard) return;
  const channel = await client.channels.fetch(config.channels.questBoard).catch(() => null);
  if (!channel) {
    console.error("Quest board: can't reach channels.questBoard.");
    return;
  }
  const payload = boardPayload();
  const row = db.prepare("SELECT channel_id, message_id FROM quest_board WHERE id = 1").get();
  if (row && row.channel_id === channel.id) {
    const message = await channel.messages.fetch(row.message_id).catch(() => null);
    if (message) {
      await message.edit(payload);
      return;
    }
  }
  const sent = await channel.send(payload);
  db.prepare(
    "INSERT INTO quest_board (id, channel_id, message_id) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET channel_id = excluded.channel_id, message_id = excluded.message_id"
  ).run(channel.id, sent.id);
}

// Every minute: expire anything past its deadline, refund bounties, redraw.
async function runQuestSweep(client) {
  const expired = quests.expireDue();
  await auto.runAutoSweep(client).catch((err) => console.error("Quest auto sweep failed:", err));
  if (!expired.length) return;
  for (const q of expired) {
    if (q.kind !== "bounty") continue;
    const poster = await client.users.fetch(q.poster_id).catch(() => null);
    await poster?.send(`Your bounty **#${q.id} · ${q.title}** expired with nobody approved. Your ${tokens.formatAmounts(q.reward)} came back to you.`).catch(() => {});
  }
  await refreshBoard(client);
}

// ---------- detail + claim ----------

// What the member sees for one quest, and which buttons they get, depends
// on where they are with it: not taken, accepted, proof pending, denied, done.
function detailPayload(quest, userId, member, note = "") {
  const status = quests.memberStatus(quest.id, userId);
  const isAuto = quests.isAuto(quest);
  const embed = new EmbedBuilder()
    .setColor(quest.kind === "quest" ? QUEST_COLOR : BOUNTY_COLOR)
    .setTitle(clip(`${quest.kind === "quest" ? `📜 Rank ${quest.rank} quest` : "🎯 Bounty"} #${quest.id}: ${quest.title}`, 256))
    .setDescription(quest.description);
  if (isAuto) embed.addFields({ name: "⚙️ Auto-tracked", value: quests.howTo(quest) });
  embed.addFields(
    { name: "Reward", value: tokens.formatAmounts(quest.reward) || "—", inline: true },
    { name: "Deadline", value: quest.deadline_at ? discordTimestamp(quest.deadline_at, "F") : "None", inline: true },
    quest.kind === "quest"
      ? { name: "Who can take it", value: `${TIER_LABELS[quests.rankTier(quest.rank)]} and up`, inline: true }
      : { name: "Posted by", value: `<@${quest.poster_id}>`, inline: true }
  );
  if (quest.kind === "quest") embed.addFields({ name: "On it / done", value: `${quests.takerCount(quest.id)} / ${quests.completerCount(quest.id)}`, inline: true });
  if (status === "accepted" && quest.type === "voice") {
    embed.addFields({ name: "Your progress", value: `${quests.voiceMinutes(quest.id, userId)} / ${quest.target.minutes} minutes`, inline: true });
  }

  const accept = new ButtonBuilder().setCustomId(ACCEPT_PREFIX + quest.id).setLabel("Add to quest list").setEmoji("➕").setStyle(ButtonStyle.Primary);
  const submit = (label) => new ButtonBuilder().setCustomId(CLAIM_PREFIX + quest.id).setLabel(label).setEmoji("✅").setStyle(ButtonStyle.Success);
  const drop = new ButtonBuilder().setCustomId(DROP_PREFIX + quest.id).setLabel("Drop it").setStyle(ButtonStyle.Secondary);

  let line;
  let buttons = [];
  if (!status) {
    const problem = quests.acceptProblem(quest, userId, member);
    line = problem ? `_${problem}_` : isAuto ? "Add it to your quest list, then just do it: it's tracked and paid automatically." : "Add it to your quest list, do it, then submit your proof.";
    buttons = [accept.setDisabled(!!problem)];
  } else if (status === "accepted") {
    line = isAuto ? "➕ **On your quest list.** Go do it: you'll be paid automatically the moment it's detected." : "➕ **On your quest list.** Done it? Submit your proof.";
    buttons = isAuto ? [drop] : [submit("Complete: submit proof"), drop];
  } else if (status === "denied") {
    line = "❌ Your last proof was denied. You can submit again.";
    buttons = [submit("Submit proof again"), drop];
  } else if (status === "pending") {
    line = `⏳ Your proof is waiting for ${quest.kind === "bounty" ? "the poster" : "an admin"} to review.`;
  } else {
    line = "✅ **Completed.** You've been paid for this one.";
  }
  if (quest.status !== "open" && status !== "approved") {
    line = "_That one is closed now._";
    buttons = [];
  }
  return {
    content: `${note ? note + "\n\n" : ""}${line}`,
    embeds: [embed],
    components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [],
    allowedMentions: { parse: [] }
  };
}

function claimModal(quest) {
  return new ModalBuilder()
    .setCustomId(CLAIM_MODAL_PREFIX + quest.id)
    .setTitle(clip(`Proof for #${quest.id}: ${quest.title}`, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("note")
          .setLabel("Your proof")
          .setPlaceholder("A link to a screenshot or clip, or a few words on how it went")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(true)
      )
    );
}

const reviewRow = (questId, userId) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${APPROVE_PREFIX}${questId}:${userId}`).setLabel("Approve").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${DENY_PREFIX}${questId}:${userId}`).setLabel("Deny").setStyle(ButtonStyle.Danger)
  );

// On the public board a click opens a private reply; on someone's own
// ephemeral screen (/m → Quests, or a reply we opened) it updates in place.
function respond(interaction, payload) {
  if (interaction.message?.flags?.has(MessageFlags.Ephemeral)) return interaction.update(payload);
  return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

async function handlePick(interaction) {
  const quest = quests.getQuest(Number(interaction.values[0]));
  if (!quest || quest.status !== "open") return respond(interaction, { content: "That one just closed.", embeds: [], components: [] });
  return respond(interaction, detailPayload(quest, interaction.user.id, interaction.member));
}

async function handleAccept(interaction) {
  const quest = quests.getQuest(Number(interaction.customId.slice(ACCEPT_PREFIX.length)));
  if (!quest) return respond(interaction, { content: "That quest doesn't exist.", embeds: [], components: [] });
  const result = quests.accept(quest.id, interaction.user.id, interaction.member);
  const note = result.error ? `⚠️ ${result.error}` : "";
  await respond(interaction, detailPayload(quests.getQuest(quest.id), interaction.user.id, interaction.member, note));
  // Keep the board's "on it" counts current, and (re)join a thread target.
  if (result.ok) {
    if (quests.isAuto(quest)) await auto.startQuest(interaction.client, quest);
    await refreshBoard(interaction.client);
  }
}

async function handleDrop(interaction) {
  const quest = quests.getQuest(Number(interaction.customId.slice(DROP_PREFIX.length)));
  if (!quest) return respond(interaction, { content: "That quest doesn't exist.", embeds: [], components: [] });
  const dropped = quests.drop(quest.id, interaction.user.id);
  await respond(interaction, detailPayload(quest, interaction.user.id, interaction.member, dropped ? "Dropped. You can accept it again any time it's open." : ""));
  if (dropped) await refreshBoard(interaction.client);
}

const STATUS_LABELS = { accepted: "➕ in progress", pending: "⏳ proof pending", denied: "❌ proof denied" };

function myQuestsPayload(userId) {
  const mine = quests.myActive(userId);
  if (!mine.length) return { content: "Your quest list is empty. Press **➕ Add to quest list** on the board to take some on.", embeds: [], components: [] };
  const lines = mine.map((q) => `**#${q.id} · ${q.title}** · ${STATUS_LABELS[q.my_status] ?? q.my_status}${quests.isAuto(q) ? " · ⚙️ auto" : ""}`);
  return {
    content: `**Your quest list:**\n${lines.join("\n").slice(0, 1800)}`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(PICK_ID)
          .setPlaceholder("Open one…")
          .addOptions(mine.slice(0, 25).map((q) => ({ label: clip(`#${q.id} ${q.title}`, 100), value: String(q.id) })))
      )
    ],
    allowedMentions: { parse: [] }
  };
}

const handleMyQuests = (interaction) => respond(interaction, myQuestsPayload(interaction.user.id));

// "Add to quest list": every open quest/bounty this member could take on
// right now, in one multi-select, so several can be accepted at once.
function addListPayload(userId, member, note = "") {
  const available = quests.listOpen().filter((q) => !quests.acceptProblem(q, userId, member));
  if (!available.length) {
    return { content: `${note ? note + "\n\n" : ""}Nothing new to add: you've taken on everything open to your rank.`, embeds: [], components: [] };
  }
  const shown = available.slice(0, 25);
  return {
    content: `${note ? note + "\n\n" : ""}Pick the quests and bounties to add to your list (as many as you like):`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(ADD_PICK_ID)
          .setPlaceholder("Add to my quest list…")
          .setMinValues(1)
          .setMaxValues(shown.length)
          .addOptions(
            shown.map((q) => ({
              label: clip(`#${q.id} ${q.kind === "quest" ? `[${q.rank}]` : "[Bounty]"} ${q.title}`, 100),
              description: clip(`${quests.isAuto(q) ? "⚙️ auto · " : ""}${q.description.replace(/\s+/g, " ")}`, 100),
              value: String(q.id)
            }))
          )
      )
    ],
    allowedMentions: { parse: [] }
  };
}

const handleAddList = (interaction) => respond(interaction, addListPayload(interaction.user.id, interaction.member));

async function handleAddPick(interaction) {
  const added = [];
  const skipped = [];
  for (const value of interaction.values) {
    const quest = quests.getQuest(Number(value));
    const result = quest ? quests.accept(quest.id, interaction.user.id, interaction.member) : { error: "gone" };
    (result.ok ? added : skipped).push(quest ? `**#${quest.id} · ${quest.title}**` : `#${value}`);
  }
  const note = [added.length ? `➕ Added: ${added.join(", ")}` : "", skipped.length ? `⚠️ Couldn't add: ${skipped.join(", ")}` : ""].filter(Boolean).join("\n");
  // Show the updated list, with the picker for anything still left.
  await respond(interaction, { ...myQuestsPayload(interaction.user.id), content: `${note}\n\n${myQuestsPayload(interaction.user.id).content}` });
  if (added.length) {
    for (const value of interaction.values) {
      const quest = quests.getQuest(Number(value));
      if (quest && quests.isAuto(quest)) await auto.startQuest(interaction.client, quest);
    }
    await refreshBoard(interaction.client);
  }
}

async function handleClaimButton(interaction) {
  const quest = quests.getQuest(Number(interaction.customId.slice(CLAIM_PREFIX.length)));
  const problem = quests.claimProblem(quest, interaction.user.id, interaction.member);
  if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
  // The modal must be the first response, so nothing networked before it.
  return interaction.showModal(claimModal(quest));
}

async function handleClaimModal(interaction) {
  const questId = Number(interaction.customId.slice(CLAIM_MODAL_PREFIX.length));
  const note = interaction.fields.getTextInputValue("note").trim();
  const result = quests.openClaim(questId, interaction.user.id, note, interaction.member);
  if (result.error) return interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });

  const quest = quests.getQuest(questId);
  const reviewer = quest.kind === "bounty" ? "The poster" : "An admin";
  const sentNote = `Proof sent. ${reviewer} will check it, and you'll get a DM either way.`;
  // The modal came from a private detail screen: refresh it in place.
  if (interaction.message?.flags?.has(MessageFlags.Ephemeral)) await interaction.update(detailPayload(quest, interaction.user.id, interaction.member, sentNote));
  else await interaction.reply({ content: sentNote, flags: MessageFlags.Ephemeral });

  const header = quest.kind === "bounty" ? `🎯 **Bounty #${questId} claim**` : `📜 **Rank ${quest.rank} quest #${questId} claim**`;
  const content = `${header} from <@${interaction.user.id}>\n**${quest.kind === "bounty" ? "Bounty" : "Quest"}:** ${clip(quest.title, 200)}\n**Proof:** ${clip(note, 1500)}`;
  const message = { content, components: [reviewRow(questId, interaction.user.id)], allowedMentions: { parse: [] } };

  // Bounties go to the poster to judge; if their DMs are closed, admins get it.
  let sent = null;
  if (quest.kind === "bounty") {
    const poster = await interaction.client.users.fetch(quest.poster_id).catch(() => null);
    sent = await poster?.send(message).catch(() => null);
  }
  if (!sent) {
    const channel = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
    const note = quest.kind === "bounty" ? `\n_(Couldn't DM the poster <@${quest.poster_id}>, so it's here. Council can approve.)_` : "";
    sent = await channel?.send({ ...message, content: content + note }).catch(() => null);
  }
  if (sent) db.prepare("UPDATE quest_claims SET alert_message_id = ? WHERE quest_id = ? AND discord_id = ?").run(sent.id, questId, interaction.user.id);
  else console.error(`Quests: couldn't deliver the claim for #${questId} anywhere.`);
}

async function handleReview(interaction) {
  const approve = interaction.customId.startsWith(APPROVE_PREFIX);
  const [questIdRaw, userId] = interaction.customId.slice((approve ? APPROVE_PREFIX : DENY_PREFIX).length).split(":");
  const questId = Number(questIdRaw);
  const quest = quests.getQuest(questId);
  if (!quests.canReview(quest, interaction.user.id, interaction.member)) {
    const who = quest?.kind === "bounty" ? "the bounty's poster or Council" : "Trusted Few+";
    return interaction.reply({ content: `Only ${who} can review this.`, flags: MessageFlags.Ephemeral });
  }

  const result = quests.reviewClaim(questId, userId, approve, interaction.user.id);
  const original = interaction.message.content;
  if (result.error) {
    return interaction.update({ content: `${original}\n\n_${result.error}_`, components: [], allowedMentions: { parse: [] } });
  }
  await interaction.update({
    content: `${original}\n\n${approve ? "✅ Approved" : "❌ Denied"} by <@${interaction.user.id}>.`,
    components: [],
    allowedMentions: { parse: [] }
  });

  const hunter = await interaction.client.users.fetch(userId).catch(() => null);
  const name = `#${questId} · ${quest.title}`;
  const dm = approve
    ? `Your proof for **${name}** was approved: you earned ${tokens.formatAmounts(quest.reward)}. Check \`/m\` → Tokens.`
    : `Your proof for **${name}** was denied.${result.quest.status === "open" ? " You can submit again while it's open." : ""}`;
  await hunter?.send(dm).catch(() => {});

  // Keeps "on it / done" current (and drops a closed bounty).
  if (approve) await refreshBoard(interaction.client);
}

module.exports = {
  PICK_ID,
  CLAIM_PREFIX,
  CLAIM_MODAL_PREFIX,
  ACCEPT_PREFIX,
  DROP_PREFIX,
  MY_QUESTS_ID,
  ADD_LIST_ID,
  ADD_PICK_ID,
  addListPayload,
  handleAddList,
  handleAddPick,
  NEW_BOUNTY_ID,
  MY_BOUNTIES_ID,
  myQuestsPayload,
  handleAccept,
  handleDrop,
  handleMyQuests,
  boardPayload,
  refreshBoard,
  runQuestSweep,
  detailPayload,
  respond,
  handlePick,
  handleClaimButton,
  handleClaimModal,
  handleReview,
  isReviewButton: (id) => id.startsWith(APPROVE_PREFIX) || id.startsWith(DENY_PREFIX)
};
