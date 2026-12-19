// WAR ALERTs: once a minute, what's new in the war (from the feed: alerts, losses, wins, clashes,
// orders) and our nodes about to fall go to config war.alertChannel as one red embed, with a
// "Send troops to G-16" button per node it names that players can still send to (commands/war.js
// handles those). Off while alertChannel is empty or no war is on.
//
// What was posted is remembered in war_alerts, so a restart doesn't post it again. The first poll
// only remembers what's already there. A node's fall warning is forgotten once it's no longer at
// risk, so the next threat to it alerts again.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const db = require("../db/db");
const config = require("../config");
const war = require("./war");

const KINDS = new Set(["alert", "loss", "win", "clash", "order"]);
const STALE_MS = 3 * 3600000; // feed lines older than this are remembered, not posted
const MAX_LINES = 10;
const MAX_BUTTONS = 5;
const RED = 0xff4d4d;
const NODE_RE = /\b[A-G]-\d{2}\b|\bCore Systems\b/g;

const fallHours = () => Number(config.war?.alertFallHours) || 3;
const seen = (key) => Boolean(db.prepare("SELECT 1 FROM war_alerts WHERE key = ?").get(key));
const remember = db.transaction((keys) => {
  const add = db.prepare("INSERT OR IGNORE INTO war_alerts (key) VALUES (?)");
  for (const key of keys) add.run(key);
});
const atRisk = (state) => (state.nodes ?? []).filter((n) => n.own === "us" && n.eta != null && n.eta <= fallHours());
const frontName = (state, id) => state.fronts?.find((f) => f.id === id)?.name ?? "The enemy";

// What hasn't been seen yet, oldest first: [{ key, text, post }]. post is false for stale feed lines.
function news(state, now = Date.now()) {
  const items = [];
  for (const f of [...(state.feed ?? [])].reverse()) {
    if (!KINDS.has(f.kind)) continue;
    const key = `feed:${f.at}:${f.text}`;
    if (seen(key)) continue;
    items.push({ key, text: f.text, post: now - Date.parse(f.at) <= STALE_MS });
  }
  for (const n of atRisk(state)) {
    const key = `fall:${n.name}`;
    if (seen(key)) continue;
    items.push({ key, text: `⚠️ ${n.name} falls in ${n.eta}h. ${frontName(state, n.tf)} has ${n.them} troops on it; it needs ${n.need} to clear.`, post: true });
  }
  return items;
}

function message(state, lines) {
  const shown = lines.slice(-MAX_LINES), more = lines.length - shown.length;
  const embed = new EmbedBuilder()
    .setTitle("WAR ALERT")
    .setURL(war.MAP_URL)
    .setColor(RED)
    .setDescription((shown.map((t) => `• ${t}`).join("\n") + (more ? `\n…and ${more} more on the map.` : "")).slice(0, 4096));
  const named = [...new Set(lines.flatMap((t) => t.match(NODE_RE) ?? []))];
  const sendable = named.filter((name) => state.nodes?.some((n) => n.name === name && n.send)).slice(0, MAX_BUTTONS);
  const rows = [];
  if (sendable.length) {
    rows.push(new ActionRowBuilder().addComponents(sendable.map((name) =>
      new ButtonBuilder().setCustomId(`war:alert:${name}`).setLabel(`Send troops to ${name}`).setStyle(ButtonStyle.Danger))));
  }
  rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("View war map").setStyle(ButtonStyle.Link).setURL(war.MAP_URL)));
  return { embeds: [embed], components: rows };
}

let problem = null;
async function poll(client, now = Date.now()) {
  const channelId = config.war?.alertChannel;
  if (!channelId) return;
  try {
    const state = await war.getWar(now);
    if (state?.war !== "on") return;
    const risky = new Set(atRisk(state).map((n) => `fall:${n.name}`));
    for (const { key } of db.prepare("SELECT key FROM war_alerts WHERE key LIKE 'fall:%'").all()) {
      if (!risky.has(key)) db.prepare("DELETE FROM war_alerts WHERE key = ?").run(key);
    }
    const items = news(state, now);
    if (!seen("seeded")) {
      remember([...items.map((i) => i.key), "seeded"]);
      return;
    }
    remember(items.filter((i) => !i.post).map((i) => i.key));
    const fresh = items.filter((i) => i.post);
    if (fresh.length) {
      const channel = await client.channels.fetch(channelId);
      await channel.send(message(state, fresh.map((i) => i.text)));
      remember(fresh.map((i) => i.key)); // only once it's posted, so a failed post is tried again
    }
    problem = null;
  } catch (err) {
    if (err.message !== problem) console.warn(`War alerts failed: ${err.message}`);
    problem = err.message;
  }
}

// One at a time, so two minutes can't post the same news.
let running = Promise.resolve();
const tick = (client) => (running = running.then(() => poll(client), () => poll(client)));

module.exports = { news, message, poll, tick };
