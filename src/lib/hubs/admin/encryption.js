const { AttachmentBuilder, MessageFlags } = require("discord.js");
const db = require("../../../db/db");
const { encode } = require("../../pigpen");
const { discordTimestampFromUnix } = require("../../time");
const { deleteMessages, botCanManage } = require("./purgeChannel");

// One toggle slot in /a: "Enable Encryption" when the invoking channel has no
// session, "Disable Encryption" when it does. While on, people talk
// normally; turning it off walks back over every human message since the
// bot's "enabled" notice, deletes them, and posts a Pigpen-encrypted
// transcript in the same channel (readable again via /m -> Pigpen ->
// Decrypt). State lives in encryption_sessions, not memory, so a pm2
// restart mid-session loses nothing — history is simply re-read on Disable.

const CHUNK_LIMIT = 1900;
const MAX_CHUNKS = 8;

// Guards against two Disable clicks racing on the same channel.
const disabling = new Set();

function getSession(channelId) {
  return db.prepare("SELECT * FROM encryption_sessions WHERE channel_id = ?").get(channelId);
}

function isActive(channelId) {
  return Boolean(getSession(channelId));
}

function usableChannel(channel) {
  return Boolean(channel && channel.isTextBased() && !channel.isDMBased());
}

async function handleEnable(interaction) {
  const channel = interaction.channel;
  if (!usableChannel(channel)) {
    return interaction.update({ content: "Encryption only works in a server text channel or thread.", components: [] });
  }
  if (!botCanManage(channel)) {
    return interaction.update({ content: "I need **Manage Messages** in this channel to encrypt it — ask an admin to grant it.", components: [] });
  }

  // Ack before any network I/O (see memory: ccn-bot-ack-before-network-io).
  await interaction.update({ content: `🔒 Enabling encryption in <#${channel.id}>...`, components: [] });

  const notice = await channel
    .send({ content: `🔒 **Encryption enabled** by ${interaction.user} — talk normally; everything from here on gets encrypted when it's turned off.` })
    .catch(() => null);
  if (!notice) {
    return interaction.editReply({ content: "Couldn't post in this channel — encryption was not enabled." });
  }

  const inserted = db
    .prepare("INSERT OR IGNORE INTO encryption_sessions (channel_id, enabled_by, start_message_id, started_at) VALUES (?, ?, ?, ?)")
    .run(channel.id, interaction.user.id, notice.id, Math.floor(Date.now() / 1000));

  if (inserted.changes === 0) {
    // Someone else enabled it between our check and now — keep theirs.
    await notice.delete().catch(() => {});
    return interaction.editReply({ content: "Encryption was already on in this channel." });
  }

  console.log(`Encryption enabled in #${channel.name} by ${interaction.user.tag}`);
  return interaction.editReply({ content: `🔒 Encryption is on in <#${channel.id}>. Use \`/a\` → **Disable Encryption** here to seal it.` });
}

// Everything after the start notice, oldest first.
async function fetchSince(channel, afterId) {
  const all = [];
  let after = afterId;
  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, after });
    if (batch.size === 0) break;
    const sorted = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    all.push(...sorted);
    after = sorted[sorted.length - 1].id;
    if (batch.size < 100) break;
  }
  return all;
}

function hhmm(timestamp) {
  return new Date(timestamp).toISOString().slice(11, 16);
}

function describeExtras(msg) {
  const extras = [];
  if (msg.flags?.has(MessageFlags.IsVoiceMessage)) {
    extras.push("[voice]");
  } else {
    for (const a of msg.attachments.values()) extras.push(a.contentType?.startsWith("image/") ? "[image]" : "[file]");
  }
  if (msg.stickers.size > 0) extras.push("[sticker]");
  return extras;
}

function logLine(msg) {
  const name = msg.member?.displayName ?? msg.author.username;
  const parts = [];
  if (msg.content && msg.content.trim()) parts.push(encode(msg.content));
  parts.push(...describeExtras(msg));
  // A literal ``` in the content would close the code block early.
  const body = parts.join(" ").replace(/```/g, "`​``");
  return `[${hhmm(msg.createdTimestamp)}] ${name}: ${body}`;
}

function chunkLines(lines) {
  const chunks = [];
  let current = "";
  for (const line of lines) {
    // A single line longer than the limit gets hard-split.
    for (let i = 0; i < line.length || i === 0; i += CHUNK_LIMIT) {
      const piece = line.slice(i, i + CHUNK_LIMIT);
      if (current.length + piece.length + 1 > CHUNK_LIMIT) {
        chunks.push(current);
        current = "";
      }
      current += (current ? "\n" : "") + piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function postLog(channel, header, lines) {
  const chunks = chunkLines(lines);
  if (chunks.length > MAX_CHUNKS) {
    const file = new AttachmentBuilder(Buffer.from(lines.join("\n"), "utf8"), { name: "encrypted-log.txt" });
    await channel.send({ content: header, files: [file] });
    return;
  }
  await channel.send({ content: header });
  for (const chunk of chunks) {
    await channel.send({ content: "```" + chunk + "```" });
  }
}

async function handleDisable(interaction) {
  const channel = interaction.channel;
  const session = getSession(interaction.channelId);
  if (!session) {
    return interaction.update({ content: "Encryption isn't on in this channel.", components: [] });
  }
  if (disabling.has(channel.id)) {
    return interaction.update({ content: "Already sealing this channel — hang on.", components: [] });
  }
  disabling.add(channel.id);

  try {
    await interaction.update({ content: "🔐 Encrypting...", components: [] });

    if (!botCanManage(channel)) {
      return await interaction.editReply({ content: "I've lost **Manage Messages** here — grant it back and try Disable again. Encryption is still on." });
    }

    const since = await fetchSince(channel, session.start_message_id);
    const captured = since.filter((msg) => !msg.author.bot && !msg.system);
    const endedAt = Math.floor(Date.now() / 1000);

    if (captured.length > 0) {
      const header =
        `🔐 **Encrypted log** — ${captured.length} message${captured.length === 1 ? "" : "s"}, ` +
        `${discordTimestampFromUnix(session.started_at, "f")} → ${discordTimestampFromUnix(endedAt, "f")}. ` +
        `Decrypt with \`/m\` → Pigpen → Decrypt.`;
      // Post the log BEFORE deleting anything, so a send failure never loses
      // the conversation outright.
      await postLog(channel, header, captured.map(logLine));
    }

    const deleted = await deleteMessages(channel, captured);
    const notice = await channel.messages.fetch(session.start_message_id).catch(() => null);
    if (notice) await notice.delete().catch(() => {});

    db.prepare("DELETE FROM encryption_sessions WHERE channel_id = ?").run(channel.id);

    const failed = captured.length - deleted;
    console.log(`Encryption disabled in #${channel.name} by ${interaction.user.tag}: ${captured.length} captured, ${deleted} deleted`);
    return await interaction.editReply({
      content:
        captured.length === 0
          ? "🔓 Encryption off — nothing was said, so there's no log."
          : `🔓 Done — ${captured.length} message${captured.length === 1 ? "" : "s"} encrypted.` +
            (failed > 0 ? ` ${failed} couldn't be deleted.` : "")
    });
  } catch (err) {
    console.error("Encryption disable error:", err);
    return await interaction
      .editReply({ content: "Something went wrong sealing this channel — encryption is still on, so you can try Disable again." })
      .catch(() => {});
  } finally {
    disabling.delete(channel.id);
  }
}

// Decides from live DB state at click time, not from the button label —
// a stale /a menu can't double-enable or disable a finished session.
function handleToggle(interaction) {
  return isActive(interaction.channelId) ? handleDisable(interaction) : handleEnable(interaction);
}

module.exports = { isActive, handleToggle };
