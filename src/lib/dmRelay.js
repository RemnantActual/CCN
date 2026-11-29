const { AttachmentBuilder } = require("discord.js");
const db = require("../db/db");
const config = require("../config");
const { isTrustedFewPlus } = require("./permissions");

// Re-upload attachments from one Discord message onto another rather than just
// linking to the original CDN URL, so images survive even if the source
// message/URL later expires or gets deleted.
function buildAttachments(message) {
  return [...message.attachments.values()].map(
    (a) => new AttachmentBuilder(a.url, { name: a.name || "file" })
  );
}

// Remembers which DM message corresponds to which thread message, so a
// reaction added/removed on either copy can be mirrored onto the other.
function recordRelayMessage(discordId, dmMessageId, threadMessageId) {
  db.prepare(
    "INSERT INTO dm_relay_messages (discord_id, dm_message_id, thread_message_id) VALUES (?, ?, ?)"
  ).run(discordId, dmMessageId, threadMessageId);
}

async function getOrCreateThreadForUser(client, user) {
  const adminChannel = await client.channels.fetch(config.channels.adminAlerts).catch((err) => {
    console.log(`DM relay: could not fetch adminAlerts channel ${config.channels.adminAlerts}: ${err.message}`);
    return null;
  });
  if (!adminChannel) return null;

  const row = db.prepare("SELECT thread_id FROM dm_threads WHERE discord_id = ?").get(user.id);
  if (row) {
    const existing = await client.channels.fetch(row.thread_id).catch((err) => {
      console.log(`DM relay: existing thread ${row.thread_id} for ${user.tag} didn't resolve (${err.message}) — will create a new one.`);
      return null;
    });
    if (existing) {
      if (existing.archived) await existing.setArchived(false).catch(() => {});
      return existing;
    }
  }

  const threadName = `DM-${user.username}-${user.id.slice(-4)}`.slice(0, 100);
  const thread = await adminChannel.threads
    .create({
      name: threadName,
      autoArchiveDuration: 10080,
      reason: `DM relay thread for ${user.tag}`
    })
    .catch((err) => {
      console.log(`DM relay: failed to create thread for ${user.tag} in adminAlerts: ${err.message}`);
      return null;
    });
  if (!thread) return null;

  db.prepare(`
    INSERT INTO dm_threads (discord_id, thread_id) VALUES (?, ?)
    ON CONFLICT(discord_id) DO UPDATE SET thread_id = ?
  `).run(user.id, thread.id, thread.id);

  console.log(`DM relay: created new thread ${thread.id} for ${user.tag}.`);
  return thread;
}

async function forwardDmToThread(client, message) {
  console.log(`DM relay: DM received from ${message.author.tag} (${message.author.id}).`);

  const thread = await getOrCreateThreadForUser(client, message.author);
  if (!thread) {
    console.log(`DM relay: no thread available for ${message.author.tag} — DM was NOT forwarded.`);
    return;
  }

  const content = message.content?.trim();
  const files = buildAttachments(message);

  const sent = await thread
    .send({
      content: `**${message.author.tag}:** ${content || (files.length ? "*[image attached]*" : "*[no text content]*")}`,
      files: files.length ? files : undefined
    })
    .catch((err) => {
      console.log(`DM relay: failed to post into thread ${thread.id} for ${message.author.tag}: ${err.message}`);
      return null;
    });

  if (sent) {
    recordRelayMessage(message.author.id, message.id, sent.id);
    console.log(`DM relay: forwarded DM from ${message.author.tag} into thread ${thread.id} as message ${sent.id}.`);
  }
}

async function forwardThreadReplyToDm(message) {
  const row = db.prepare("SELECT discord_id FROM dm_threads WHERE thread_id = ?").get(message.channelId);
  if (!row) {
    console.log(`DM relay: message in channel ${message.channelId} isn't a known DM-relay thread — ignoring.`);
    return;
  }

  // The admin-alerts channel is already role-gated in Discord, but replies leave
  // the server and land in a real agent's DMs, so double-check the sender's
  // tier server-side too rather than trusting channel permissions alone.
  if (!isTrustedFewPlus(message.member)) {
    console.log(`DM relay: ${message.author.tag} replied in thread ${message.channelId} but isn't Trusted Few+ — blocked.`);
    await message.react("⛔").catch(() => {});
    return;
  }

  const user = await message.client.users.fetch(row.discord_id).catch((err) => {
    console.log(`DM relay: could not fetch target user ${row.discord_id} for thread ${message.channelId}: ${err.message}`);
    return null;
  });
  if (!user) return;

  const content = message.content?.trim();
  const files = buildAttachments(message);
  if (!content && !files.length) return;

  const sentDm = await user
    .send({ content: content || undefined, files: files.length ? files : undefined })
    .catch((err) => {
      console.log(`DM relay: failed to DM ${user.tag}: ${err.message}`);
      return null;
    });

  if (!sentDm) {
    await message.react("⚠").catch(() => {});
    await message.reply("Could not deliver — this agent's DMs may be closed.").catch(() => {});
  } else {
    recordRelayMessage(row.discord_id, sentDm.id, message.id);
    console.log(`DM relay: forwarded thread reply to ${user.tag}'s DM as message ${sentDm.id}.`);
    await message.react("✅").catch(() => {});
  }
}

function findRelayRow(messageId) {
  return db
    .prepare("SELECT * FROM dm_relay_messages WHERE dm_message_id = ? OR thread_message_id = ?")
    .get(messageId, messageId);
}

// Given a relay row and which side just fired an event, resolves the Channel
// object for the *other* side (the DM channel with the agent, or the thread).
async function resolveCounterpartChannel(row, isThreadSide, client) {
  if (isThreadSide) {
    return client.users.createDM(row.discord_id).catch(() => null);
  }
  const threadRow = db.prepare("SELECT thread_id FROM dm_threads WHERE discord_id = ?").get(row.discord_id);
  return threadRow ? client.channels.fetch(threadRow.thread_id).catch(() => null) : null;
}

// Mirrors a reaction added/removed on one side of a relayed DM (the agent's DM,
// or its copy in the admin thread) onto the other side.
async function forwardReaction(reaction, user, client, added) {
  const message = reaction.message;

  const row = findRelayRow(message.id);
  if (!row) return;

  const emoji = reaction.emoji;
  const isThreadSide = message.id === row.thread_message_id;

  if (isThreadSide) {
    // Reaction is on the thread copy — mirror to the agent's DM. Same
    // server-side tier check as thread replies; don't rely on channel
    // permissions alone.
    const member = await message.guild.members.fetch(user.id).catch(() => null);
    if (!isTrustedFewPlus(member)) return;
  }

  const targetChannel = await resolveCounterpartChannel(row, isThreadSide, client);
  const targetMessageId = isThreadSide ? row.dm_message_id : row.thread_message_id;
  if (!targetChannel || !targetMessageId) return;

  const targetMessage = await targetChannel.messages.fetch(targetMessageId).catch(() => null);
  if (!targetMessage) return;

  if (added) {
    await targetMessage.react(emoji).catch(() => {});
  } else {
    const existing = targetMessage.reactions.cache.find((r) =>
      (r.emoji.id ?? r.emoji.name) === (emoji.id ?? emoji.name)
    );
    if (existing) await existing.users.remove(client.user.id).catch(() => {});
  }
}

// When one side of a relayed message gets deleted, delete CCN's own copy on
// the other side too — e.g. an admin deletes their reply in the thread, so the
// bot deletes the DM it already sent the agent for that reply. Never touches
// anyone else's message: a bot can't delete another user's DM message anyway,
// and shouldn't delete an admin's own thread message just because its DM copy
// disappeared.
async function forwardDeletion(message, client) {
  const row = findRelayRow(message.id);
  if (!row) {
    console.log(`Deletion relay: message ${message.id} has no relay mapping, ignoring.`);
    return;
  }

  // The mapping only matters until one side is gone — drop it either way.
  db.prepare("DELETE FROM dm_relay_messages WHERE id = ?").run(row.id);

  const isThreadSide = message.id === row.thread_message_id;
  const counterpartId = isThreadSide ? row.dm_message_id : row.thread_message_id;
  if (!counterpartId) {
    console.log(`Deletion relay: mapping row ${row.id} has no counterpart id, nothing to delete.`);
    return;
  }

  const counterpartChannel = await resolveCounterpartChannel(row, isThreadSide, client);
  if (!counterpartChannel) {
    console.log(`Deletion relay: could not resolve counterpart channel for mapping row ${row.id}.`);
    return;
  }

  const counterpartMessage = await counterpartChannel.messages.fetch(counterpartId).catch(() => null);
  if (!counterpartMessage) {
    console.log(`Deletion relay: counterpart message ${counterpartId} for mapping row ${row.id} not found (already gone?).`);
    return;
  }
  if (counterpartMessage.author.id !== client.user.id) {
    console.log(
      `Deletion relay: counterpart message ${counterpartId} wasn't sent by CCN (author ${counterpartMessage.author.id}), leaving it alone.`
    );
    return;
  }

  await counterpartMessage.delete().catch((err) =>
    console.log(`Deletion relay: failed to delete counterpart message ${counterpartId}: ${err.message}`)
  );
  console.log(`Deletion relay: deleted counterpart message ${counterpartId} for mapping row ${row.id}.`);
}

module.exports = {
  getOrCreateThreadForUser,
  forwardDmToThread,
  forwardThreadReplyToDm,
  forwardReaction,
  forwardDeletion,
  recordRelayMessage
};
