const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} = require("discord.js");
const config = require("../config");
const war = require("../lib/war");
const tokens = require("../lib/tokens");
const { requireTier, hasMinimumTier } = require("../lib/permissions");
const warPass = require("../lib/warPass");
const warMailbox = require("../lib/warMailbox");
const { stepperRow } = require("../lib/hubs/admin/tokens");

// /war: the Outer Heaven war on the message board's War tab (see lib/war.js).
// Shows where the war stands, with Send troops and Buy troops under it. Every
// reply is ephemeral and links to the map; what players do shows on the map
// and in its feed, never in Discord. Viewing is open to all; sending and
// buying need Cognizants or above.
//
// Every button carries what it needs in its custom id (the token and amount
// being bought, the node picked), so a /war panel still works after a restart.
//
// Send troops: a dropdown of the nodes players can send to right now, most
// urgent first (the site says which ones and how many each needs), then a box
// for the amount, filled in with what the node needs. A send waits in war_outbox and goes out with
// the next batch, within a minute; the pool shown leaves out troops already on their way.

const MAIN_ID = "war:main";
const SEND_ID = "war:send";
const SEND_PICK_ID = "war:send:pick"; // the node dropdown
const SEND_TYPE_ID = "war:send:type"; // "Type a node" for one the dropdown doesn't list
const SEND_MODAL_ID = "war:send:modal"; // + ":" + node when the node was picked
const BUY_ID = "war:buy";
const BUY_TOKEN_PREFIX = "war:buy:tok:"; // + token
const BUY_STEP_PREFIX = "war:buy:step:"; // + token:amount:delta
const BUY_OK_PREFIX = "war:buy:ok:"; // + token:amount

const MIN_TIER = "cognizants";
const COOLDOWN_MS = 30 * 1000; // per member, between sends
const GREEN = 0x4ef08a; // the board's own colour, when no front is named
const FEED_LINES = 3;
const REFUSED_MS = 60 * 60 * 1000; // a refused send stays on the panel this long

// Troops per token, from config.json war.troopPrices.
const PRICES = config.war?.troopPrices ?? {};
const priced = () => tokens.TOKENS.filter((t) => PRICES[t.key] > 0);

const lastSend = new Map(); // member id -> ms of their last posted send

const mapButton = (node, label = node ? "See it on the map" : "View war map") =>
  new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(war.mapUrl(node));
const mapRow = (node) => new ActionRowBuilder().addComponents(mapButton(node));
// A short private answer that still points at the map.
const note = (content, node) => ({ content, embeds: [], components: [mapRow(node)] });

// ---------- the panel ----------

function colorOf(state) {
  const order = state.orders?.find((o) => o.state === "open");
  const node = order && state.nodes?.find((n) => n.name === order.node);
  // A taken node's owner, or for one we hold, whoever is on it.
  const front = node && (node.own !== "us" ? node.own : node.tf);
  const color = state.fronts?.find((f) => f.id === front)?.color;
  return color ? parseInt(color.slice(1), 16) : GREEN;
}

// signin: a link to the map signed in as this member (lib/warPass.js), for Cognizants+ when it's on.
function panel(state, signin = null) {
  const embed = new EmbedBuilder().setTitle("THE WAR").setURL(war.MAP_URL);
  const closed = war.closedReason(state);
  if (closed === "No war right now.") {
    return { content: "", embeds: [embed.setColor(GREEN).setDescription(closed)], components: [mapRow()] };
  }
  const nodes = state.nodes ?? [];
  const open = (state.orders ?? []).filter((o) => o.state === "open");
  const feed = (state.feed ?? []).slice(0, FEED_LINES).map((f) => `• ${f.text}`);
  const refused = (state.rejected ?? []).find((r) => r.move === "send" && Date.now() - Date.parse(r.at) < REFUSED_MS);
  embed
    .setColor(colorOf(state))
    .setDescription(closed)
    .addFields(
      { name: "We hold", value: `${nodes.filter((n) => n.own === "us").length}/${nodes.length}`, inline: true },
      { name: "Player pool", value: `${war.freePool(state)} troops`, inline: true },
      { name: "Major order", value: open.map((o) => `${o.kind === "take" ? "Take" : "Hold"} ${o.node}`).join("\n") || "None" },
      { name: "Latest", value: feed.join("\n").slice(0, 1024) || "Nothing yet." },
      ...(refused ? [{ name: "Last failed deployment", value: refused.why.slice(0, 1024) }] : [])
    );
  return {
    content: "",
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(SEND_ID).setLabel("Send troops").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(BUY_ID).setLabel("Buy troops").setStyle(ButtonStyle.Success).setDisabled(!priced().length),
        mapButton()
      ),
      ...(signin ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("Open the map signed in").setStyle(ButtonStyle.Link).setURL(signin))] : [])
    ]
  };
}

async function signinFor(interaction) {
  if (!warMailbox.isOn() || !hasMinimumTier(interaction.member, MIN_TIER)) return null;
  const hook = await warMailbox.hookFor(interaction.client);
  if (!hook) return null;
  const name = interaction.member?.displayName ?? interaction.user.globalName ?? interaction.user.username ?? interaction.user.tag;
  return warPass.signinUrl({ id: interaction.user.id, name }, hook);
}

// Loads the war and shows it, or says why it can't. Call after acking.
async function showPanel(interaction) {
  try {
    return await interaction.editReply(panel(await war.getWar(), await signinFor(interaction)));
  } catch (err) {
    return interaction.editReply(note(`Couldn't load the war. ${err.message}`));
  }
}

// ---------- sending ----------

const cooldownLeft = (userId) => Math.ceil((COOLDOWN_MS - (Date.now() - (lastSend.get(userId) ?? 0))) / 1000);

// node: the picked one (only the amount is asked); none: a box for the node too.
function sendModal(node, need) {
  const box = (id, label, placeholder, max, value) => {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setStyle(TextInputStyle.Short).setMaxLength(max).setRequired(true);
    if (value) input.setValue(value);
    return new ActionRowBuilder().addComponents(input);
  };
  const amount = box("amount", `Troops (1 to ${war.MAX_SEND})`, "50", 4, need > 0 ? String(Math.min(need, war.MAX_SEND)) : "");
  return new ModalBuilder()
    .setCustomId(node ? `${SEND_MODAL_ID}:${node}` : SEND_MODAL_ID)
    .setTitle(node ? `Send troops at ${node}` : "Send troops")
    .addComponents(...(node ? [] : [box("node", "Node", "G-01, or Core Systems", 12)]), amount);
}

const KINDS = { order: ["Major order", "🎯"], attack: ["Under attack", "🚨"], hurt: ["Hurt", "🩹"], take: ["Take it", "💥"], ally: ["Help our ally", "🤝"] };
function option(state, n) {
  const ally = war.isAlly(state, n);
  const kind = n.order ? "order" : ally ? "ally" : n.own === "us" ? (n.them > 0 ? "attack" : "hurt") : "take";
  const front = (id) => state.fronts?.find((f) => f.id === id)?.name ?? "Enemy";
  const hp = `${Math.ceil(n.hp)} HP`;
  const desc = n.own === "us"
    ? [hp, n.them ? `${n.them} enemy troops on it` : "", `${n.need} to ${n.them ? "clear" : "repair"}${n.them && n.hp < 100 ? " and repair" : ""}`]
    : ally
      ? [`${front(n.own)} (ally)`, hp, n.atk ? `${front(n.af)} attacking with ${n.atk}` : "", `${n.need} to ${n.atk ? "save" : "repair"}`]
      : [`${front(n.own)}${war.sideOf(state, n.own) === "neutral" ? " (neutral)" : ""}`, hp, n.them ? `${n.them} troops on it` : "", `${n.need} to take`];
  return {
    label: `${n.name} · ${KINDS[kind][0]}`,
    description: desc.filter(Boolean).join(" · ").slice(0, 100),
    value: `${n.name}|${n.need}`, // the need fills in the amount box
    emoji: KINDS[kind][1]
  };
}

function sendPick(state) {
  const list = war.targets(state);
  const lead = list.length
    ? `Where to? Most urgent first. The pool has **${war.freePool(state)}** troops.`
    : "Nowhere needs troops right now. You can still type a node.";
  const rows = list.length
    ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(SEND_PICK_ID).setPlaceholder("Pick a node").addOptions(list.map((n) => option(state, n))))]
    : [];
  return {
    content: lead,
    embeds: [],
    components: [...rows, new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(SEND_TYPE_ID).setLabel("Type a node").setStyle(ButtonStyle.Secondary), back(), mapButton())]
  };
}

async function handleSendButton(interaction) {
  if (!(await requireTier(interaction, MIN_TIER))) return;
  const wait = cooldownLeft(interaction.user.id);
  if (wait > 0) return interaction.reply({ ...note(`You can send again in ${wait} seconds.`), flags: MessageFlags.Ephemeral });
  await interaction.deferUpdate(); // ack before network I/O
  try {
    const state = await war.getWar();
    const closed = war.closedReason(state);
    if (closed) return interaction.editReply(note(`${closed} Nothing can be sent.`));
    return interaction.editReply(sendPick(state));
  } catch (err) {
    return interaction.editReply(note(`Couldn't load the war. ${err.message}`));
  }
}

async function handleSendPick(interaction) {
  if (!(await requireTier(interaction, MIN_TIER))) return;
  const [name, need] = String(interaction.values?.[0] ?? "").split("|");
  const node = war.nodeName(name);
  if (!node) return interaction.reply({ ...note("That isn't a node."), flags: MessageFlags.Ephemeral });
  const wait = cooldownLeft(interaction.user.id);
  if (wait > 0) return interaction.reply({ ...note(`You can send again in ${wait} seconds.`, node), flags: MessageFlags.Ephemeral });
  // need is from when the dropdown was made: a modal has to be the first answer, so there's no fresh read.
  return interaction.showModal(sendModal(node, Number(need)));
}

async function handleSendModal(interaction) {
  if (!(await requireTier(interaction, MIN_TIER))) return;
  const picked = interaction.customId.slice(SEND_MODAL_ID.length + 1);
  const node = war.nodeName(picked || interaction.fields.getTextInputValue("node"));
  const n = war.troopCount(interaction.fields.getTextInputValue("amount"));
  const reply = (content, at) => interaction.reply({ ...note(content, at), flags: MessageFlags.Ephemeral });
  if (!node) return reply("That isn't a node. Write it like G-01 (rings A to G), or Core Systems.");
  if (!n) return reply(`Send a whole number of troops, from 1 to ${war.MAX_SEND}.`);
  const wait = cooldownLeft(interaction.user.id);
  if (wait > 0) return reply(`You can send again in ${wait} seconds.`);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // ack before network I/O
  const r = await sendAs(interaction.user, node, n);
  return interaction.editReply(note(r.text, r.node));
}

// A send by user ({ id, tag }), from Discord or the map (lib/warMailbox.js): { ok, text, node }.
// A quick check only: the rules check it all again when the move is replayed.
async function sendAs(user, node, n) {
  const wait = cooldownLeft(user.id);
  if (wait > 0) return { ok: false, text: `You can send again in ${wait} seconds.`, node };
  try {
    const state = await war.getWar();
    const closed = war.closedReason(state);
    if (closed) return { ok: false, text: `${closed} Nothing was sent.` };
    if (state.nodes?.some((x) => x.name) && !state.nodes.some((x) => x.name === node)) return { ok: false, text: `There's no node called ${node} on the map.` };
    const free = war.freePool(state);
    if (free < n) return { ok: false, text: `The pool has only ${free} troops${war.queuedSends() ? " not already on their way" : ""}. Nothing was sent.`, node };
    return await queued(user, node, n);
  } catch (err) {
    return { ok: false, text: `Couldn't send. ${err.message}` };
  }
}

// Queues a send to go out with the next batch (within a minute): { ok, text, node }.
// The cooldown starts only once it's queued.
async function queued(user, node, n) {
  if (!war.isConnected()) return { ok: false, text: "Couldn't send. The war isn't connected. Add `WAR_GITHUB_TOKEN` to the bot's `.env` and restart it." };
  if (!(await war.getIssue())) return { ok: false, text: "No war right now. Nothing was sent." };
  lastSend.set(user.id, Date.now());
  war.queueSend(node, n, user.id);
  console.log(`War: ${user.tag} sent ${n} troops at ${node}`);
  return { ok: true, text: `Sent ${n} troops at ${node}. It shows on the map within a minute.`, node };
}

// ---------- alert buttons ----------
//
// A WAR ALERT (lib/warAlerts.js) has a "Send troops to G-16" button per node it names. From there a
// member can send up to config war.alertShare percent of the free pool, so one alert can't empty it.

const ALERT_PREFIX = "war:alert:"; // + node
const ALERT_GO_PREFIX = "war:alert:go:"; // + node:n
const ALERT_OTHER_PREFIX = "war:alert:other:"; // + node
const ALERT_MODAL_PREFIX = "war:alert:modal:"; // + node
const SHARE = Math.min(100, Math.max(1, Number(config.war?.alertShare) || 30)) / 100;
const capOf = (state) => Math.floor(war.freePool(state) * SHARE);
const frontName = (state, id) => state.fronts?.find((f) => f.id === id)?.name ?? "The enemy";

// Why nothing can be sent at node, or null.
function alertProblem(state, node) {
  const closed = war.closedReason(state);
  if (closed) return `${closed} Nothing can be sent.`;
  const n = state.nodes?.find((x) => x.name === node);
  if (!n) return `There's no node called ${node} on the map.`;
  if (!n.send) return `${node} doesn't need troops right now.`;
  return null;
}

function alertAmounts(state, node, lead = "") {
  const n = state.nodes.find((x) => x.name === node);
  const free = war.freePool(state), cap = capOf(state);
  const head = n.own === "us"
    ? [`**${node}**`, `${Math.ceil(n.hp)} HP`, n.them ? `${frontName(state, n.tf)} has ${n.them} troops on it` : "", n.eta != null ? `falls in ${n.eta}h` : ""].filter(Boolean).join(" · ")
    : war.isAlly(state, n)
      ? [`**${node}** (${frontName(state, n.own)}, our ally)`, `${Math.ceil(n.hp)} HP`, n.atk ? `${frontName(state, n.af)} is attacking it with ${n.atk} troops` : ""].filter(Boolean).join(" · ")
      : `**${node}** (${frontName(state, n.own)}) · ${Math.ceil(n.hp)} HP`;
  if (cap < 1) {
    return note(`${lead}${head}\nThe pool has ${free} troops: too few to send from an alert. \`/war\` can still send them.`, node);
  }
  const need = n.need ?? 0;
  const values = [...new Set([Math.min(need, cap), Math.round(cap / 4), Math.round(cap / 2), cap])].filter((v) => v >= 1).sort((a, b) => a - b).slice(0, 4);
  const label = (v) => (v === need ? `Send ${v} (all it needs)` : v === cap ? `Send ${v} (max)` : `Send ${v}`);
  return {
    content: `${lead}${head}\nIt needs **${need}**. From an alert you can send up to **${cap}** (${Math.round(SHARE * 100)}% of the pool's ${free}).`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(values.map((v) =>
        new ButtonBuilder().setCustomId(`${ALERT_GO_PREFIX}${node}:${v}`).setLabel(label(v)).setStyle(v === need ? ButtonStyle.Danger : ButtonStyle.Secondary))),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ALERT_OTHER_PREFIX + node).setLabel("Other amount").setStyle(ButtonStyle.Secondary),
        mapButton(node)
      )
    ]
  };
}

async function handleAlert(interaction, node) {
  if (!(await requireTier(interaction, MIN_TIER))) return;
  const wait = cooldownLeft(interaction.user.id);
  if (wait > 0) return interaction.reply({ ...note(`You can send again in ${wait} seconds.`, node), flags: MessageFlags.Ephemeral });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // ack before network I/O
  try {
    const state = await war.getWar();
    const problem = alertProblem(state, node);
    return interaction.editReply(problem ? note(problem, node) : alertAmounts(state, node));
  } catch (err) {
    return interaction.editReply(note(`Couldn't load the war. ${err.message}`, node));
  }
}

// A send from an alert's amounts, by button or the Other amount box. Checks it all again against the war now.
async function handleAlertGo(interaction, node, n) {
  if (!(await requireTier(interaction, MIN_TIER))) return;
  await interaction.deferUpdate(); // ack before network I/O
  const answer = (content, at = node) => interaction.editReply(note(content, at));
  const wait = cooldownLeft(interaction.user.id);
  if (wait > 0) return answer(`You can send again in ${wait} seconds.`);
  try {
    const state = await war.getWar();
    const problem = alertProblem(state, node);
    if (problem) return answer(problem);
    const cap = capOf(state);
    if (n > cap) return interaction.editReply(alertAmounts(state, node, `The pool changed: from an alert you can send up to ${cap} now.\n\n`));
    const r = await queued(interaction.user, node, n);
    return answer(r.text, r.node);
  } catch (err) {
    return answer(`Couldn't send. ${err.message}`);
  }
}

const alertModal = (node) =>
  new ModalBuilder()
    .setCustomId(ALERT_MODAL_PREFIX + node)
    .setTitle(`Send troops at ${node}`)
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("amount").setLabel("Troops").setPlaceholder("50").setStyle(TextInputStyle.Short).setMaxLength(4).setRequired(true)));

async function handleAlertModal(interaction, node) {
  if (!(await requireTier(interaction, MIN_TIER))) return;
  const n = war.troopCount(interaction.fields.getTextInputValue("amount"));
  if (!n) return interaction.reply({ ...note(`Send a whole number of troops, from 1 to ${war.MAX_SEND}.`, node), flags: MessageFlags.Ephemeral });
  return handleAlertGo(interaction, node, n);
}

// ---------- buying ----------

const back = () => new ButtonBuilder().setCustomId(MAIN_ID).setLabel("Back").setStyle(ButtonStyle.Secondary);
const priceList = () => priced().map((t) => `${tokens.emoji(t.key)} ${t.label}: ${PRICES[t.key]} troops`).join("\n");

function buyPick(userId, lead = "") {
  const balances = tokens.getBalances(userId);
  const button = (t) =>
    new ButtonBuilder().setCustomId(BUY_TOKEN_PREFIX + t.key).setLabel(`${t.label} (${balances[t.key]})`).setEmoji(tokens.buttonEmoji(t.key)).setStyle(ButtonStyle.Secondary).setDisabled(!balances[t.key]);
  const rows = [1, 2, 3]
    .map((tier) => priced().filter((t) => t.tier === tier).map(button))
    .filter((buttons) => buttons.length)
    .map((buttons) => new ActionRowBuilder().addComponents(buttons));
  return {
    content: `${lead ? lead + "\n\n" : ""}Buy troops for the player pool with your tokens. Each token buys:\n${priceList()}\n\nPick a token:`,
    embeds: [],
    components: [...rows, new ActionRowBuilder().addComponents(back(), mapButton())]
  };
}

function buyAmount(userId, token, amount) {
  const have = tokens.getBalance(userId, token);
  amount = Math.max(0, Math.min(amount, have));
  return {
    content: `How many ${tokens.emoji(token)} **${tokens.label(token)}**? You have ${have}.\n${amount ? `${amount} → **${amount * PRICES[token]} troops**` : "Pick an amount."}`,
    embeds: [],
    components: [
      stepperRow(`${BUY_STEP_PREFIX}${token}:${amount}:`, amount),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${BUY_OK_PREFIX}${token}:${amount}`).setLabel("Buy").setStyle(ButtonStyle.Success).setDisabled(!amount),
        new ButtonBuilder().setCustomId(BUY_ID).setLabel("Back").setStyle(ButtonStyle.Secondary)
      )
    ]
  };
}

async function handleBuy(interaction, token, amount) {
  await interaction.deferUpdate(); // ack before network I/O
  const r = await buyAs(interaction.user, token, amount);
  if (r.short) return interaction.editReply(buyPick(interaction.user.id, r.text));
  return interaction.editReply(note(r.ok ? `Bought ${r.troops} troops for the player pool with ${tokens.formatAmounts(r.cost)}. They show on the map in a few minutes.` : r.text));
}

// A purchase by user ({ id, tag }), from Discord or the map: { ok, troops, cost } or { ok: false, text, short? }.
// short: they don't have the tokens. The tokens go back if the troops can't be posted.
async function buyAs(user, token, amount) {
  if (!PRICES[token] || !Number.isInteger(amount) || amount < 1) return { ok: false, text: "That can't be bought." };
  const troops = amount * PRICES[token];
  const cost = { [token]: amount };
  try {
    const closed = war.closedReason(await war.getWar());
    if (closed) return { ok: false, text: `${closed} Nothing was bought.` };
  } catch (err) {
    return { ok: false, text: `Couldn't check the war. ${err.message} Nothing was bought.` };
  }
  const meta = { reason: "war_troops", actorId: user.id, ref: String(troops) };
  if (!tokens.spend(user.id, cost, meta)) return { ok: false, short: true, text: "You don't have that many anymore." };
  let posted = false, problem = "No war right now.";
  try {
    posted = await war.postMoves([["earn", { kind: "buy", n: troops, by: user.id }]]);
  } catch (err) {
    problem = err.message;
  }
  if (!posted) {
    tokens.grantMany(user.id, cost, { ...meta, reason: "war_troops_refund" });
    return { ok: false, text: `Couldn't buy. ${problem} Your tokens are back.` };
  }
  console.log(`War: ${user.tag} bought ${troops} troops for ${tokens.formatPlain(cost)}`);
  return { ok: true, troops, cost };
}

// ---------- routing ----------

module.exports = {
  data: new SlashCommandBuilder().setName("war").setDescription("The Outer Heaven war: where it stands, and sending or buying troops"),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // ack before network I/O
    return showPanel(interaction);
  },

  async handleButton(interaction) {
    const id = interaction.customId;
    if (id === MAIN_ID) {
      await interaction.deferUpdate();
      return showPanel(interaction);
    }
    if (id.startsWith(ALERT_GO_PREFIX)) {
      const rest = id.slice(ALERT_GO_PREFIX.length), at = rest.lastIndexOf(":");
      const node = war.nodeName(rest.slice(0, at)), n = war.troopCount(rest.slice(at + 1));
      if (node && n) return handleAlertGo(interaction, node, n);
      return;
    }
    if (id.startsWith(ALERT_OTHER_PREFIX)) {
      const node = war.nodeName(id.slice(ALERT_OTHER_PREFIX.length));
      if (!node || !(await requireTier(interaction, MIN_TIER))) return;
      const wait = cooldownLeft(interaction.user.id);
      if (wait > 0) return interaction.reply({ ...note(`You can send again in ${wait} seconds.`, node), flags: MessageFlags.Ephemeral });
      return interaction.showModal(alertModal(node));
    }
    if (id.startsWith(ALERT_PREFIX)) {
      const node = war.nodeName(id.slice(ALERT_PREFIX.length));
      return node ? handleAlert(interaction, node) : undefined;
    }
    if (id === SEND_ID) return handleSendButton(interaction);
    if (id === SEND_TYPE_ID) {
      if (!(await requireTier(interaction, MIN_TIER))) return;
      return interaction.showModal(sendModal());
    }
    if (!(await requireTier(interaction, MIN_TIER))) return;
    if (id === BUY_ID) return interaction.update(buyPick(interaction.user.id));
    if (id.startsWith(BUY_TOKEN_PREFIX)) {
      const token = id.slice(BUY_TOKEN_PREFIX.length);
      return PRICES[token] ? interaction.update(buyAmount(interaction.user.id, token, 1)) : interaction.update(buyPick(interaction.user.id));
    }
    if (id.startsWith(BUY_STEP_PREFIX)) {
      const [token, amount, delta] = id.slice(BUY_STEP_PREFIX.length).split(":");
      return interaction.update(buyAmount(interaction.user.id, token, Number(amount) + Number(delta)));
    }
    if (id.startsWith(BUY_OK_PREFIX)) {
      const [token, amount] = id.slice(BUY_OK_PREFIX.length).split(":");
      if (!PRICES[token] || !(Number(amount) >= 1)) return interaction.update(buyPick(interaction.user.id));
      return handleBuy(interaction, token, Number(amount));
    }
  },

  handleModal(interaction) {
    const id = interaction.customId;
    if (id.startsWith(ALERT_MODAL_PREFIX)) {
      const node = war.nodeName(id.slice(ALERT_MODAL_PREFIX.length));
      return node ? handleAlertModal(interaction, node) : undefined;
    }
    if (id === SEND_MODAL_ID || id.startsWith(SEND_MODAL_ID + ":")) return handleSendModal(interaction);
  },

  handleSelect(interaction) {
    if (interaction.customId === SEND_PICK_ID) return handleSendPick(interaction);
  },

  // For the map (lib/warMailbox.js): the same checks and moves as the buttons.
  sendAs,
  buyAs,
  cooldownLeft,
  prices: () => priced().map((t) => ({ key: t.key, label: t.label, troops: PRICES[t.key] })),

  forget: () => lastSend.clear() // for tests
};
