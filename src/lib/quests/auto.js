const tokens = require("../tokens");
const quests = require("./quests");
const { getType } = require("../orders/types");

// Automatic quests: the same order types and matchers as /a Order (src/lib/
// orders/types), run over every open non-manual quest instead of the single
// active order. A quest row has the shape the matchers read (type, target,
// id), so they're used unchanged. Only members who pressed Accept are ever
// completed, and each is paid once (quests.completeAuto).
//
// Fed from the same places as orders.handleEvent (messageCreate, reactions,
// poll votes, presence, check-ins, recruits) and from the quest sweep.

async function finish(client, quest, userId) {
  if (!quests.completeAuto(quest.id, userId)) return false;
  require("./board").refreshBoard(client);
  const user = await client.users.fetch(userId).catch(() => null);
  await user?.send(`📜 Quest complete: **#${quest.id} · ${quest.title}**. You earned ${tokens.formatAmounts(quest.reward)}. Check \`/m\` → Tokens.`).catch(() => {});
  return true;
}

const isAccepted = (quest, userId) => quests.memberStatus(quest.id, userId) === "accepted";

async function handleQuestEvent(client, kind, ...args) {
  for (const quest of quests.listOpenAuto()) {
    if (quest.target.pending) continue;
    const match = getType(quest.type)?.events?.[kind];
    if (!match) continue;
    const userId = match(quest, ...args);
    if (userId && isAccepted(quest, userId)) await finish(client, quest, userId);
  }
}

// Per minute (from the quest sweep): sweep-checked types (game) and a minute
// of voice credit for accepted members in a voice quest's channel.
async function runAutoSweep(client) {
  for (const quest of quests.listOpenAuto()) {
    if (quest.target.pending) continue;
    const type = getType(quest.type);
    const accepted = new Set(quests.acceptedMembers(quest.id));
    if (!accepted.size) continue;
    if (type.matchingMembers) {
      for (const userId of type.matchingMembers(client, quest)) if (accepted.has(userId)) await finish(client, quest, userId);
    }
    if (type.presentMembers) {
      for (const userId of type.presentMembers(client, quest)) {
        if (!accepted.has(userId)) continue;
        if (quests.creditVoiceMinute(quest.id, userId) >= quest.target.minutes) await finish(client, quest, userId);
      }
    }
  }
}

// Runs each open quest's start hook (e.g. joining a target thread so its
// messages arrive). Returns a warning string or null. Network I/O.
async function startQuest(client, quest) {
  const start = getType(quest.type)?.start;
  return start ? start(client, quest).catch((err) => `Setup failed: ${err.message}`) : null;
}

async function startAll(client) {
  for (const quest of quests.listOpenAuto()) {
    const warning = await startQuest(client, quest);
    if (warning) console.warn(`Quest #${quest.id}: ${warning}`);
  }
}

module.exports = { handleQuestEvent, runAutoSweep, startQuest, startAll };
