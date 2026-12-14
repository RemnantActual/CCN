const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder } = require("discord.js");
const db = require("../../../db/db");
const config = require("../../../config");
const tokens = require("../../tokens");
const cyberware = require("../../cyberware");
const customRoles = require("../../customRoles");
const referrals = require("../../referrals");
const { isPublic, deliver } = require("./deliver");

// /m Tokens: a member's balance, fusion buttons, and the rewards list.
// Respects /m public:True like the oracle tools. The buttons are long-lived
// "tok:" ids that carry the owner's id (a public panel can be clicked by
// anyone, and outlives pendingState's 10 minutes), so presses from anyone
// else get a short ephemeral refusal.
//
// Rewards come from config.rewards: [{ id, name, cost: { red: 1, ... },
// grants: { role: "<role id>" }, { manual: "what an admin hands over" } or
// { cyberware: "<catalog id>" } } or { customRole: true }].

const FUSE_PREFIX = "tok:fuse:";
const REWARDS_PREFIX = "tok:rewards:";
const BALANCE_PREFIX = "tok:balance:";
const PREVIEW_PREFIX = "tok:preview:";
const REDEEM_PREFIX = "tok:redeem:";
const CR_BUY_PREFIX = "tok:crbuy:";
const CR_ROLE_PREFIX = "tok:crrole:";
const CR_EDIT_PREFIX = "tok:credit:";
const CR_PICK_PREFIX = "tok:crpick:";
const CR_MODAL_BUY_PREFIX = "tok:crmodal:buy:";
const CR_MODAL_EDIT_PREFIX = "tok:crmodal:edit:";
const REWARDS_PER_PAGE = 15; // 3 rows of 5, leaving a row for paging and one for Back to menu

const REWARDS = config.rewards ?? [];

function balancePanel(user, note = "") {
  const balances = tokens.getBalances(user.id);
  const ownedCount = customRoles.listOwned(user.id).length;
  const embed = new EmbedBuilder()
    .setColor(0xc9a227)
    .setTitle(`🪙 ${user.displayName ?? user.username}'s tokens`)
    .setDescription(
      `${note ? note + "\n\n" : ""}${tokens.formatBalances(balances)}\n\n${referrals.formatReferralStats(referrals.referralStats(user.id))}`
    )
    .setFooter({ text: "Fusions you can afford are lit up. Tokens can't be traded." });

  const fuseButton = (r) =>
    new ButtonBuilder()
      .setCustomId(`${FUSE_PREFIX}${user.id}:${r.key}`)
      .setLabel(tokens.recipeLabel(r))
      .setEmoji(tokens.buttonEmoji(r.output))
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!tokens.canAfford(balances, r.inputs));
  const [secondary, spectrum] = [tokens.RECIPES.slice(0, 3), tokens.RECIPES.slice(3)];
  return {
    content: "",
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(secondary.map(fuseButton)),
      new ActionRowBuilder().addComponents(spectrum.map(fuseButton)),
      new ActionRowBuilder().addComponents(
        [
          new ButtonBuilder().setCustomId(REWARDS_PREFIX + user.id).setLabel("Rewards").setEmoji("🎁").setStyle(ButtonStyle.Secondary),
          ownedCount > 0 &&
            new ButtonBuilder()
              .setCustomId(CR_ROLE_PREFIX + user.id)
              .setLabel(ownedCount > 1 ? "My roles" : "My role")
              .setEmoji("🎨")
              .setStyle(ButtonStyle.Secondary)
        ].filter(Boolean)
      )
    ]
  };
}

// What this member would pay for a reward right now. Custom roles get
// pricier with each one owned (customRoles.priceFor); everything else is flat.
const costOf = (user, reward) => (reward.grants?.customRole ? customRoles.priceFor(user.id, reward.cost) : reward.cost);

function grantText(reward) {
  if (reward.grants?.role) return `the <@&${reward.grants.role}> role`;
  if (reward.grants?.customRole) return "a hoisted role with your own name and color";
  if (reward.grants?.manual) return reward.grants.manual;
  if (reward.grants?.cyberware) return cyberware.getItem(reward.grants.cyberware)?.name ?? "a piece that's no longer in the catalog";
  return "nothing configured";
}

const pageCount = () => Math.max(1, Math.ceil(REWARDS.length / REWARDS_PER_PAGE));
const pageOf = (reward) => Math.floor(REWARDS.indexOf(reward) / REWARDS_PER_PAGE);

// A chrome reward's name is already the piece, so its second line says what it does.
function rewardDetail(reward) {
  const chrome = reward.grants?.cyberware && cyberware.getItem(reward.grants.cyberware);
  return chrome ? `${cyberware.slotInfo(chrome.slot)?.label ?? chrome.slot} · ${chrome.description}` : grantText(reward);
}

function rewardsPanel(user, note = "", requestedPage = 0) {
  const balances = tokens.getBalances(user.id);
  const pages = pageCount();
  const page = Math.min(Math.max(0, requestedPage), pages - 1);
  const shown = REWARDS.slice(page * REWARDS_PER_PAGE, (page + 1) * REWARDS_PER_PAGE);
  const lines = shown.map((r) => `**${r.name}** · ${tokens.formatAmounts(costOf(user, r))}\n↳ ${rewardDetail(r)}`);
  const embed = new EmbedBuilder()
    .setColor(0xc9a227)
    .setTitle("🎁 Rewards")
    .setDescription(`${note ? note + "\n\n" : ""}${lines.length ? lines.join("\n\n") : "No rewards configured yet."}`)
    .setFooter({ text: `Page ${page + 1} of ${pages} · Pick one to preview it. Nothing is spent yet.` });

  const buttons = shown.map((r) =>
    new ButtonBuilder()
      .setCustomId(`${PREVIEW_PREFIX}${user.id}:${r.id}`)
      .setLabel(r.name.slice(0, 80))
      .setStyle(tokens.canAfford(balances, costOf(user, r)) ? ButtonStyle.Success : ButtonStyle.Secondary)
  );
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  const pageButton = (target, label, disabled) =>
    new ButtonBuilder().setCustomId(`${REWARDS_PREFIX}${user.id}:${target}`).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
  const nav = [new ButtonBuilder().setCustomId(BALANCE_PREFIX + user.id).setLabel("Back").setStyle(ButtonStyle.Secondary)];
  if (pages > 1) nav.unshift(pageButton(page - 1, "Previous", page === 0), pageButton(page + 1, "Next", page === pages - 1));
  rows.push(new ActionRowBuilder().addComponents(nav));
  return { content: "", embeds: [embed], components: rows };
}

// Why this member can't buy this reward right now, or null if they can.
function buyProblem(user, reward, member) {
  if (!tokens.canAfford(tokens.getBalances(user.id), costOf(user, reward))) return "You don't have the tokens for this yet.";
  if (!reward.grants?.cyberware) return null;
  const chrome = cyberware.getItem(reward.grants.cyberware);
  if (!chrome) return "This piece isn't in the catalog anymore.";
  const cap = cyberware.maxInstallsFor(member);
  const reason = cyberware.checkInstall(user.id, chrome, cap);
  if (reason === "slot") return `${cyberware.installProblem(reason, cap)} Trade it in from /m → Cyberware → Swap instead.`;
  return reason ? cyberware.installProblem(reason, cap) : null;
}

// Chrome into an empty slot: the organic part goes to Cryo (one Tier I token,
// the buyer's pick) or is discarded. "discard" or a Tier I key, else null.
const ORGANIC_CHOICES = [...cyberware.CRYO_FEE_TOKENS, "discard"];
const organicChoice = (value) => (ORGANIC_CHOICES.includes(value) ? value : null);
const cryoFee = (choice) => (choice && choice !== "discard" ? { [choice]: 1 } : {});

// Buy buttons for a chrome piece: Cryo with each Tier I colour, or Discard.
function chromeBuyButtons(user, reward, problem) {
  const balances = tokens.getBalances(user.id);
  const withFee = (choice) => {
    const total = { ...reward.cost };
    for (const [t, n] of Object.entries(cryoFee(choice))) total[t] = (total[t] ?? 0) + n;
    return total;
  };
  return ORGANIC_CHOICES.map((choice) => {
    const button = new ButtonBuilder()
      .setCustomId(`${REDEEM_PREFIX}${user.id}:${reward.id}:${choice}`)
      .setLabel(choice === "discard" ? "Buy · Discard" : "Buy · Cryo")
      .setStyle(choice === "discard" ? ButtonStyle.Danger : ButtonStyle.Success)
      .setDisabled(Boolean(problem) || !tokens.canAfford(balances, withFee(choice)));
    if (choice !== "discard") button.setEmoji(tokens.buttonEmoji(choice) ?? "🧊");
    return button;
  });
}

function previewPanel(user, reward, member) {
  const chrome = reward.grants?.cyberware && cyberware.getItem(reward.grants.cyberware);
  const slotLabel = chrome && (cyberware.slotInfo(chrome.slot)?.label ?? chrome.slot);
  const details = chrome
    ? `**Slot:** ${slotLabel}\n${chrome.description}\n\n**Your organic ${slotLabel.toLowerCase()}:**\n🧊 **Cryo:** +1 Tier I token of your choice. You can sell this chrome later for its full price and get your ${slotLabel.toLowerCase()} back.\n🗑️ **Discard:** free, but this slot has to stay chrome forever. You can still swap pieces.`
    : reward.grants?.customRole
      ? `**You get:** ${grantText(reward)}, listed under the Custom Roles divider. You'll pick the name and color next.\nChanging it later costs ${tokens.formatAmounts(customRoles.EDIT_COST)}.\nEach custom role you own adds +1 to the price of the next.`
      : `**You get:** ${grantText(reward)}`;
  const problem = buyProblem(user, reward, member);
  const embed = new EmbedBuilder()
    .setColor(0xc9a227)
    .setTitle(reward.name)
    .setDescription(`${details}\n\n**Cost:** ${tokens.formatAmounts(costOf(user, reward))}${problem ? `\n\n⚠️ ${problem}` : ""}`)
    .setFooter({ text: "Nothing is spent until you press Buy." });
  return {
    content: "",
    embeds: [embed],
    components: chrome
      ? [
          new ActionRowBuilder().addComponents(chromeBuyButtons(user, reward, problem)),
          new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`${REWARDS_PREFIX}${user.id}:${pageOf(reward)}`).setLabel("Cancel").setStyle(ButtonStyle.Secondary))
        ]
      : [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${reward.grants?.customRole ? CR_BUY_PREFIX : REDEEM_PREFIX}${user.id}:${reward.id}`).setLabel("Buy").setStyle(ButtonStyle.Success).setDisabled(Boolean(problem)),
            new ButtonBuilder().setCustomId(`${REWARDS_PREFIX}${user.id}:${pageOf(reward)}`).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
          )
        ]
  };
}

// Entry point for a main-menu "Tokens" click.
async function start(interaction) {
  const payload = balancePanel(interaction.user);
  if (!isPublic(interaction)) return interaction.update(payload);
  await interaction.update({ content: "Posting...", components: [] });
  return deliver(interaction, payload, true);
}

// "tok:<action>:<ownerId>[:<arg>]" -> { ownerId, arg }, or null after
// refusing a press from someone else.
async function claim(interaction, prefix) {
  const [ownerId, arg] = interaction.customId.slice(prefix.length).split(":");
  if (ownerId !== interaction.user.id) {
    await interaction.reply({ content: "That's someone else's token panel. Open your own with `/m` → Tokens.", flags: MessageFlags.Ephemeral });
    return null;
  }
  return { ownerId, arg };
}

async function handleButton(interaction) {
  const id = interaction.customId;

  if (id.startsWith(FUSE_PREFIX)) {
    const claimed = await claim(interaction, FUSE_PREFIX);
    if (!claimed) return;
    const recipe = tokens.RECIPES.find((r) => r.key === claimed.arg);
    const ok = recipe && tokens.fuse(interaction.user.id, recipe.key);
    const note = ok ? `✨ Fused ${tokens.recipeLabel(recipe)}.` : "You don't have the tokens for that fusion anymore.";
    return interaction.update(balancePanel(interaction.user, note));
  }
  if (id.startsWith(REWARDS_PREFIX)) {
    const claimed = await claim(interaction, REWARDS_PREFIX);
    if (!claimed) return;
    return interaction.update(rewardsPanel(interaction.user, "", Number(claimed.arg) || 0));
  }
  if (id.startsWith(BALANCE_PREFIX)) {
    if (!(await claim(interaction, BALANCE_PREFIX))) return;
    return interaction.update(balancePanel(interaction.user));
  }
  if (id.startsWith(PREVIEW_PREFIX)) {
    const claimed = await claim(interaction, PREVIEW_PREFIX);
    if (!claimed) return;
    const reward = REWARDS.find((r) => r.id === claimed.arg);
    return interaction.update(reward ? previewPanel(interaction.user, reward, interaction.member) : rewardsPanel(interaction.user, "That reward no longer exists."));
  }
  if (id.startsWith(REDEEM_PREFIX)) {
    const claimed = await claim(interaction, REDEEM_PREFIX);
    if (!claimed) return;
    const choice = interaction.customId.slice(REDEEM_PREFIX.length).split(":")[2];
    return redeem(interaction, REWARDS.find((r) => r.id === claimed.arg), organicChoice(choice));
  }
  if (id.startsWith(CR_BUY_PREFIX)) {
    const claimed = await claim(interaction, CR_BUY_PREFIX);
    if (!claimed) return;
    return openBuyModal(interaction, REWARDS.find((r) => r.id === claimed.arg && r.grants?.customRole));
  }
  if (id.startsWith(CR_ROLE_PREFIX)) {
    if (!(await claim(interaction, CR_ROLE_PREFIX))) return;
    return interaction.update(myRolePanel(interaction.user, interaction.guild));
  }
  if (id.startsWith(CR_EDIT_PREFIX)) {
    const claimed = await claim(interaction, CR_EDIT_PREFIX);
    if (!claimed) return;
    return openEditModal(interaction, claimed.arg);
  }
}

// The "which role?" picker on a My roles panel with more than one role.
async function handleSelectMenu(interaction) {
  if (!interaction.customId.startsWith(CR_PICK_PREFIX)) return;
  if (!(await claim(interaction, CR_PICK_PREFIX))) return;
  return interaction.update(myRolePanel(interaction.user, interaction.guild, "", interaction.values[0]));
}

async function redeem(interaction, reward, organic = null) {
  const user = interaction.user;
  const panel = (note) => rewardsPanel(user, note, reward ? pageOf(reward) : 0);
  if (!reward) return interaction.update(panel("That reward no longer exists."));
  // Custom roles go through their own modal flow (tok:crbuy:), never here.
  if (reward.grants?.customRole) return interaction.update(previewPanel(user, reward));
  const roleId = reward.grants?.role;
  if (roleId && interaction.guildId !== process.env.GUILD_ID) return interaction.update(panel("Role rewards can only be redeemed in the server."));
  if (roleId && interaction.member?.roles?.cache?.has(roleId)) {
    return interaction.update(panel(`You already have ${grantText(reward)}.`));
  }

  const chrome = reward.grants?.cyberware ? cyberware.getItem(reward.grants.cyberware) : null;
  const cap = cyberware.maxInstallsFor(interaction.member);
  if (reward.grants?.cyberware) {
    if (!chrome) return interaction.update(panel("That piece isn't in the catalog anymore. No tokens were spent."));
    const reason = cyberware.checkInstall(user.id, chrome, cap);
    if (reason) return interaction.update(panel(`${cyberware.installProblem(reason, cap)} No tokens were spent.`));
    // An old Buy button from before Cryo existed: make them choose.
    if (!organic) return interaction.update(previewPanel(user, reward, interaction.member));
  }
  const fee = chrome ? cryoFee(organic) : {};

  // Spend first (atomic, synchronous), then grant; refund if granting fails.
  const spent = tokens.spendMany(user.id, [
    [reward.cost, { reason: "redeem", actorId: user.id, ref: reward.id }],
    [fee, { reason: "cryo_fee", actorId: user.id, ref: reward.id }]
  ]);
  if (!spent) return interaction.update(panel("You can't afford that reward."));
  const { lastInsertRowid } = db
    .prepare("INSERT INTO reward_redemptions (discord_id, reward_id, cost) VALUES (?, ?, ?)")
    .run(user.id, reward.id, JSON.stringify(reward.cost));
  await interaction.update({ content: "Redeeming...", embeds: [], components: [] });

  let granted = true;
  if (roleId) granted = await interaction.member.roles.add(roleId).then(() => true, () => false);
  if (chrome) granted = cyberware.install(user.id, chrome, cap, organic !== "discard").ok;
  if (!granted) {
    tokens.grantMany(user.id, reward.cost, { reason: "redeem_refund", actorId: null, ref: reward.id });
    tokens.grantMany(user.id, fee, { reason: "redeem_refund", actorId: null, ref: reward.id });
    db.prepare("DELETE FROM reward_redemptions WHERE id = ?").run(lastInsertRowid);
    const failure = chrome ? "I couldn't install that piece." : "I couldn't give you that role (check my role position/permissions).";
    return interaction.editReply(panel(`${failure} Your tokens were refunded.`));
  }

  const organicNote = chrome ? (organic === "discard" ? " Organic part discarded." : ` Organic part in Cryo (${tokens.formatAmounts(fee)}).`) : "";
  if (reward.grants?.manual || chrome) {
    const handover = reward.grants?.manual ? ` To hand over: ${reward.grants.manual}` : organicNote;
    const alerts = await interaction.client.channels.fetch(config.channels.adminAlerts).catch(() => null);
    await alerts
      ?.send({ content: `🎁 <@${user.id}> redeemed **${reward.name}** (${tokens.formatAmounts(reward.cost)}).${handover}`, allowedMentions: { parse: [] } })
      .catch(() => {});
  }
  return interaction.editReply(panel(`🎁 Redeemed **${reward.name}**: you got ${grantText(reward)}.${organicNote}`));
}

// ---- Custom roles ----

const customRoleReward = () => REWARDS.find((r) => r.grants?.customRole);
const plainAmounts = (amounts) =>
  Object.entries(amounts)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `${n} ${t}`)
    .join(", ");
const roleColor = (role) => role?.colors?.primaryColor ?? role?.color ?? 0;

// Puts a warning note at the top of a panel's embed.
function withNote(payload, note) {
  const embed = EmbedBuilder.from(payload.embeds[0]);
  embed.setDescription(`⚠️ ${note}\n\n${embed.data.description ?? ""}`);
  return { ...payload, embeds: [embed] };
}

// The member's role row to act on: the one they picked (if it's really
// theirs), else their oldest -- which is also what an old single-role
// "tok:credit:<userId>" button with no row id lands on.
function pickRow(userId, rowId) {
  const owned = customRoles.listOwned(userId);
  return owned.find((r) => String(r.id) === String(rowId)) ?? owned[0] ?? null;
}

const PICKER_LIMIT = 25; // Discord's max options in one select

function myRolePanel(user, guild, note = "", rowId = null) {
  const owned = customRoles.listOwned(user.id);
  const row = pickRow(user.id, rowId);
  const roleOf = (r) => guild?.roles.cache.get(r.role_id) ?? null;
  const role = row ? roleOf(row) : null;
  const canEdit = tokens.canAfford(tokens.getBalances(user.id), customRoles.EDIT_COST);

  const describe = (r) => {
    const found = roleOf(r);
    if (found) return `<@&${found.id}> \`${customRoles.hexOf(roleColor(found))}\``;
    return guild ? "*missing from the server (editing it recreates it)*" : "*open Tokens in the server to see this role*";
  };
  let body;
  if (!row) body = "You don't have a custom role yet. Buy one from **Rewards**.";
  else if (owned.length === 1) body = `**Role:** ${describe(row)}`;
  else {
    const list = owned.map((r) => `${r.id === row.id ? "▶" : "•"} ${describe(r)}`).join("\n");
    body = `${list.length > 3000 ? `${list.slice(0, 2999)}…` : list}\n\n**Editing:** ${describe(row)}`;
  }

  const embed = new EmbedBuilder()
    .setColor(roleColor(role) || 0xc9a227)
    .setTitle(owned.length > 1 ? `🎨 My custom roles (${owned.length})` : "🎨 My custom role")
    .setDescription(`${note ? note + "\n\n" : ""}${body}\n\n**Edit cost:** ${tokens.formatAmounts(customRoles.EDIT_COST)}`)
    .setFooter({
      text: [
        canEdit ? "Nothing is spent until you submit the edit form." : "You don't have the tokens for an edit right now.",
        owned.length > PICKER_LIMIT && `The picker shows your ${PICKER_LIMIT} newest roles.`
      ]
        .filter(Boolean)
        .join(" ")
    });

  const components = [];
  if (owned.length > 1) {
    const choices = owned.slice(-PICKER_LIMIT);
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(CR_PICK_PREFIX + user.id)
          .setPlaceholder("Pick a role to edit")
          .addOptions(
            choices.map((r) => ({
              label: (roleOf(r)?.name ?? `Role #${owned.indexOf(r) + 1}`).slice(0, 100),
              value: String(r.id),
              description: roleOf(r) ? customRoles.hexOf(roleColor(roleOf(r))) : undefined,
              default: r.id === row.id
            }))
          )
      )
    );
  }
  const buttons = [];
  if (row) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`${CR_EDIT_PREFIX}${user.id}:${row.id}`)
        .setLabel(`Edit (${plainAmounts(customRoles.EDIT_COST)})`)
        .setStyle(ButtonStyle.Primary)
        .setDisabled(!canEdit || !guild)
    );
  }
  buttons.push(new ButtonBuilder().setCustomId(BALANCE_PREFIX + user.id).setLabel("Back").setStyle(ButtonStyle.Secondary));
  components.push(new ActionRowBuilder().addComponents(buttons));
  return { content: "", embeds: [embed], components };
}

// Posts to the admin channel without pinging anyone. Call only after acking.
async function adminAlert(client, content) {
  const alerts = await client.channels.fetch(config.channels.adminAlerts).catch(() => null);
  await alerts?.send({ content, allowedMentions: { parse: [] } }).catch(() => {});
}

const DIVIDERS_MISSING = "Custom roles aren't set up right now (the role dividers are missing). The admins have been told.";

// What blocks a custom role buy/edit before anything is spent (sync, cache only).
function customRoleProblem(interaction) {
  if (!interaction.inGuild() || interaction.guildId !== process.env.GUILD_ID || !interaction.guild) return "Custom roles can only be managed in the server.";
  if (!customRoles.band(interaction.guild)) return DIVIDERS_MISSING;
  return null;
}

async function alertIfDividersMissing(interaction, problem) {
  if (problem !== DIVIDERS_MISSING) return;
  await adminAlert(interaction.client, "⚠️ A member tried to use custom roles, but the Custom Roles / Special Roles divider roles weren't found. Check `customRoles` in config.json.");
}

async function openBuyModal(interaction, reward) {
  const user = interaction.user;
  if (!reward) return interaction.update(rewardsPanel(user, "That reward no longer exists."));
  const problem = customRoleProblem(interaction) ?? buyProblem(user, reward);
  if (problem) {
    await interaction.update(withNote(previewPanel(user, reward), problem));
    return alertIfDividersMissing(interaction, problem);
  }
  return interaction.showModal(customRoles.modal(`${CR_MODAL_BUY_PREFIX}${user.id}:${reward.id}`, "Create your custom role"));
}

async function openEditModal(interaction, rowId) {
  const user = interaction.user;
  const guild = interaction.guild;
  const row = pickRow(user.id, rowId);
  if (!row) return interaction.update(myRolePanel(user, guild, "You don't have a custom role yet."));
  const panel = (note) => myRolePanel(user, guild, note, row.id);
  const problem = customRoleProblem(interaction);
  if (problem) {
    await interaction.update(panel(`⚠️ ${problem}`));
    return alertIfDividersMissing(interaction, problem);
  }
  if (!tokens.canAfford(tokens.getBalances(user.id), customRoles.EDIT_COST)) {
    return interaction.update(panel("You don't have the tokens for an edit."));
  }
  const role = guild.roles.cache.get(row.role_id);
  const prefill = role ? { name: role.name, color: roleColor(role) } : null;
  return interaction.showModal(customRoles.modal(`${CR_MODAL_EDIT_PREFIX}${user.id}:${row.id}`, "Edit your custom role", prefill));
}

async function handleModalSubmit(interaction) {
  const id = interaction.customId;
  if (id.startsWith(CR_MODAL_BUY_PREFIX)) {
    if (!(await claim(interaction, CR_MODAL_BUY_PREFIX))) return;
    return submitBuy(interaction);
  }
  if (id.startsWith(CR_MODAL_EDIT_PREFIX)) {
    const claimed = await claim(interaction, CR_MODAL_EDIT_PREFIX);
    if (!claimed) return;
    return submitEdit(interaction, claimed.arg);
  }
}

async function submitBuy(interaction) {
  const user = interaction.user;
  const guild = interaction.guild;
  const reward = customRoleReward();
  if (!reward) return interaction.update(rewardsPanel(user, "That reward no longer exists."));
  const preview = (note) => withNote(previewPanel(user, reward), note);

  const problem = customRoleProblem(interaction) ?? buyProblem(user, reward);
  if (problem) {
    await interaction.update(preview(problem));
    return alertIfDividersMissing(interaction, problem);
  }
  const { name, swatch, hex } = customRoles.readModal(interaction);
  const parsed = customRoles.validate(guild, name, swatch, hex);
  if (parsed.error) return interaction.update(preview(`${parsed.error} Nothing was spent.`));

  // Price, reserve and spend in one synchronous transaction before the ack,
  // so two quick submits can't both buy at the same (lower) price. The
  // pending row counts toward the next price as soon as it exists.
  const bought = db.transaction(() => {
    const price = costOf(user, reward);
    const rowId = customRoles.reserve(user.id);
    if (!tokens.spend(user.id, price, { reason: "redeem", actorId: user.id, ref: reward.id })) throw new Error("unaffordable");
    const { lastInsertRowid } = db
      .prepare("INSERT INTO reward_redemptions (discord_id, reward_id, cost) VALUES (?, ?, ?)")
      .run(user.id, reward.id, JSON.stringify(price));
    return { price, rowId, redemptionId: lastInsertRowid };
  });
  let purchase;
  try {
    purchase = bought();
  } catch (err) {
    if (err.message !== "unaffordable") throw err;
    return interaction.update(preview("You can't afford that reward."));
  }
  const { price, rowId, redemptionId } = purchase;
  await interaction.update({ content: "Creating your role...", embeds: [], components: [] });

  let role;
  try {
    role = await customRoles.create(guild, interaction.member, parsed);
  } catch (err) {
    tokens.grantMany(user.id, price, { reason: "redeem_refund", actorId: null, ref: reward.id });
    db.prepare("DELETE FROM reward_redemptions WHERE id = ?").run(redemptionId);
    customRoles.release(rowId);
    console.error("Custom role create failed:", err);
    await adminAlert(interaction.client, `⚠️ Custom role for <@${user.id}> failed (${err.message}), tokens refunded.`);
    return interaction.editReply(preview("I couldn't create your role. Your tokens were refunded and the admins have been told."));
  }
  customRoles.setRoleId(rowId, role.id);
  await adminAlert(
    interaction.client,
    `🎨 <@${user.id}> bought a custom role: <@&${role.id}> **${parsed.name}** (${customRoles.hexOf(parsed.color)}) · cost ${tokens.formatAmounts(price)}`
  );
  return interaction.editReply(myRolePanel(user, guild, `🎨 Your role <@&${role.id}> is live.`, rowId));
}

async function submitEdit(interaction, rowId) {
  const user = interaction.user;
  const guild = interaction.guild;
  const row = pickRow(user.id, rowId);
  if (!row) return interaction.update(myRolePanel(user, guild, "You don't have a custom role yet."));
  const panel = (note) => myRolePanel(user, guild, note, row.id);
  const problem = customRoleProblem(interaction);
  if (problem) {
    await interaction.update(panel(`⚠️ ${problem}`));
    return alertIfDividersMissing(interaction, problem);
  }

  const oldRole = guild.roles.cache.get(row.role_id);
  const before = oldRole ? `**${oldRole.name}** (${customRoles.hexOf(roleColor(oldRole))})` : "*(missing role)*";
  const { name, swatch, hex } = customRoles.readModal(interaction);
  const parsed = customRoles.validate(guild, name, swatch, hex, row.role_id);
  if (parsed.error) return interaction.update(panel(`⚠️ ${parsed.error} Nothing was spent.`));

  const cost = customRoles.EDIT_COST;
  if (!tokens.spend(user.id, cost, { reason: "redeem", actorId: user.id, ref: "custom-role-edit" })) {
    return interaction.update(panel("You can't afford an edit."));
  }
  const { lastInsertRowid } = db
    .prepare("INSERT INTO reward_redemptions (discord_id, reward_id, cost) VALUES (?, ?, ?)")
    .run(user.id, "custom-role-edit", JSON.stringify(cost));
  await interaction.update({ content: "Updating your role...", embeds: [], components: [] });

  let result;
  try {
    result = await customRoles.edit(guild, interaction.member, row, parsed);
  } catch (err) {
    tokens.grantMany(user.id, cost, { reason: "redeem_refund", actorId: null, ref: "custom-role-edit" });
    db.prepare("DELETE FROM reward_redemptions WHERE id = ?").run(lastInsertRowid);
    console.error("Custom role edit failed:", err);
    await adminAlert(interaction.client, `⚠️ Custom role edit for <@${user.id}> failed (${err.message}), tokens refunded.`);
    return interaction.editReply(panel("I couldn't update your role. Your tokens were refunded and the admins have been told."));
  }
  if (result.recreated) customRoles.setRoleId(row.id, result.role.id);
  customRoles.markEdited(row.id);
  await adminAlert(
    interaction.client,
    `🎨 <@${user.id}> edited their custom role <@&${result.role.id}>: ${before} → **${parsed.name}** (${customRoles.hexOf(parsed.color)}) · cost ${tokens.formatAmounts(cost)}${result.recreated ? " (role was missing, recreated)" : ""}`
  );
  return interaction.editReply(panel("🎨 Role updated."));
}

module.exports = { start, handleButton, handleSelectMenu, handleModalSubmit };

