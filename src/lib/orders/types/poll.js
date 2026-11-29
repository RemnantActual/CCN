const { parseLink, link, fetchTarget } = require("./messageTarget");

// Vote on a poll. Completes on any vote in the target poll. The poll is
// either one that already exists (pasted link) or one the bot posts at the
// moment the order goes live, so no vote can land before the order does.

const MAX_QUESTION = 300;
const MAX_ANSWER = 55;
const MAX_HOURS = 768; // Discord's limit (32 days)

// Pure: the admin's "create a poll" modal input -> { spec } or { error }.
function parseCreate({ question, answers, hours }) {
  const q = (question ?? "").trim();
  if (!q) return { error: "The poll needs a question." };
  if (q.length > MAX_QUESTION) return { error: `The question can be at most ${MAX_QUESTION} characters.` };
  const list = (answers ?? "")
    .split("\n")
    .map((a) => a.trim())
    .filter(Boolean);
  if (list.length < 2 || list.length > 10) return { error: "A poll needs 2 to 10 answers, one per line." };
  const long = list.find((a) => a.length > MAX_ANSWER);
  if (long) return { error: `Answers can be at most ${MAX_ANSWER} characters ("${long.slice(0, 20)}..." is too long).` };
  const h = (hours ?? "").trim() === "" ? 24 : Number(hours);
  if (!Number.isInteger(h) || h < 1 || h > MAX_HOURS) return { error: `Poll length must be a whole number of hours from 1 to ${MAX_HOURS}.` };
  return { spec: { question: q, answers: list, hours: h } };
}

module.exports = {
  key: "poll",
  label: "Vote on a poll",
  target: "message",
  targetHint: "Link to the poll message (right-click it → Copy Message Link)",
  createLabel: "Create a new poll",
  existingLabel: "Use an existing poll",
  createFields: [
    { id: "question", label: "Question", style: "short", max: MAX_QUESTION, required: true },
    { id: "answers", label: "Answers (one per line, 2 to 10)", style: "paragraph", max: 10 * (MAX_ANSWER + 1), required: true },
    { id: "hours", label: "Poll length in hours (1-768, default 24)", style: "short", max: 3, required: false }
  ],
  parseCreate,
  parseTarget: parseLink,
  async validate(client, target) {
    const { message, error } = await fetchTarget(client, target);
    if (error) return error;
    if (!message.poll) return "That message doesn't have a poll on it.";
    return null;
  },
  // Network I/O, called after acking at Post time. Throws on failure.
  async create(client, channelId, spec) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) throw new Error(`I can't post in <#${channelId}>.`);
    const message = await channel
      .send({
        poll: { question: { text: spec.question }, answers: spec.answers.map((text) => ({ text })), duration: spec.hours, allowMultiselect: false }
      })
      .catch((err) => {
        throw new Error(`Couldn't post the poll in <#${channelId}> (does the bot have Send Polls there?): ${err.message}`);
      });
    return { guildId: message.guildId, channelId: message.channelId, messageId: message.id, question: spec.question };
  },
  describe: (target) =>
    target.pending
      ? `Vote on a new poll in <#${target.channelId}>: **${target.create.question}**`
      : `Vote on [this poll](${link(target)})${target.question ? `: **${target.question}**` : "."}`,
  events: {
    pollVote: (order, answer, userId) => (answer.poll?.messageId === order.target.messageId ? userId : null)
  }
};
