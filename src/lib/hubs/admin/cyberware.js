const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder } = require("discord.js");
const cyberware = require("../../cyberware");
const { requireTier } = require("../../permissions");

// /a Cyberware: pick a member, see their chrome, apply a piece for free or
// remove one. Removing asks for a second press because it deletes the record.
// The ids carry the member and slot, so nothing here depends on pendingState.

const USER_SELECT_ID = "ab:cyb:user";
const REMOVE_PREFIX = "ab:cyb:remove:";
const CONFIRM_PREFIX = "ab:cyb:confirm:";
const VIEW_PREFIX = "ab:cyb:view:";
const APPLY_PREFIX = "ab:cyb:apply:";
const APPLY_SLOT_PREFIX = "ab:cyb:slot:";

function components() {
  return [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(USER_SELECT_ID).setPlaceholder("Member whose cyberware to view..."))];
}

// The target's cap depends on their tier. Panels read it from the member
// cache (no network call before the ack); a cache miss gives null, which
// shows the apply menus anyway. The real check happens in handleApplySelect.
const cachedCap = (interaction, memberId) => {
  const member = interaction.guild?.members?.cache?.get(memberId) ?? interaction.members?.get?.(memberId);
  return member ? cyberware.maxInstallsFor(member) : null;
};

// Slot first, then piece: a select menu holds 25 options and the catalog is
// bigger than that.
function applyRows(memberId, installed, slotKey, cap) {
  if (cap != null && installed.length >= cap) return [];
  const taken = new Set(installed.map((row) => row.slot));
  const slots = cyberware.SLOTS.filter((slot) => !taken.has(slot.key) && cyberware.CATALOG.some((item) => item.slot === slot.key)).map((slot) => ({
    label: slot.label,
    value: slot.key,
    default: slot.key === slotKey
  }));
  if (!slots.length) return [];
  const rows = [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(APPLY_SLOT_PREFIX + memberId).setPlaceholder("Apply chrome: pick a slot...").addOptions(slots))];
  if (slotKey && !taken.has(slotKey)) {
    const pieces = cyberware.CATALOG.filter((item) => item.slot === slotKey).slice(0, 25);
    rows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(APPLY_PREFIX + memberId)
          .setPlaceholder("Pick the piece...")
          .addOptions(pieces.map((item) => ({ label: item.name.slice(0, 100), value: item.id, description: item.description })))
      )
    );
  }
  return rows;
}

function memberPanel(memberId, cap, note = "", slotKey = null) {
  const installed = cyberware.getInstalled(memberId);
  const body = installed.map(cyberware.formatInstall).join("\n") || "No chrome installed.";
  const buttons = installed.map((row) =>
    new ButtonBuilder().setCustomId(`${REMOVE_PREFIX}${memberId}:${row.slot}`).setLabel(`Remove: ${row.item_name}`.slice(0, 80)).setStyle(ButtonStyle.Danger)
  );
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  return {
    content: `${note ? note + "\n\n" : ""}<@${memberId}>'s cyberware${cap != null ? ` (${installed.length}/${cap})` : ""}:\n\n${body}`,
    components: [...rows, ...applyRows(memberId, installed, slotKey, cap), ...components()],
    allowedMentions: { parse: [] }
  };
}

function handleUserSelect(interaction) {
  const memberId = interaction.users.first().id;
  return interaction.update(memberPanel(memberId, cachedCap(interaction, memberId)));
}

async function handleApplySelect(interaction) {
  if (!(await requireTier(interaction, "trustedFew"))) return;
  if (interaction.customId.startsWith(APPLY_SLOT_PREFIX)) {
    const memberId = interaction.customId.slice(APPLY_SLOT_PREFIX.length);
    return interaction.update(memberPanel(memberId, cachedCap(interaction, memberId), "", interaction.values[0]));
  }
  const memberId = interaction.customId.slice(APPLY_PREFIX.length);
  const item = cyberware.getItem(interaction.values[0]);
  if (!item) return interaction.update(memberPanel(memberId, cachedCap(interaction, memberId), "That piece isn't in the catalog anymore."));
  // Ack first: resolving the target's tier may need a member fetch.
  await interaction.deferUpdate();
  const target = await interaction.guild?.members.fetch(memberId).catch(() => null);
  const cap = cyberware.maxInstallsFor(target);
  const result = cyberware.install(memberId, item, cap);
  return interaction.editReply(memberPanel(memberId, cap, result.ok ? `✅ Applied **${item.name}**.` : `⚠️ ${cyberware.installProblem(result.reason, cap)}`));
}

function confirmPanel(memberId, slot, cap) {
  const row = cyberware.getInstalled(memberId).find((r) => r.slot === slot);
  if (!row) return memberPanel(memberId, cap, "That piece is already gone.");
  return {
    content: `Remove **${row.item_name}** from <@${memberId}>? This deletes the record.`,
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${CONFIRM_PREFIX}${memberId}:${slot}`).setLabel("Remove").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(VIEW_PREFIX + memberId).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
      )
    ],
    allowedMentions: { parse: [] }
  };
}

async function handleButton(interaction) {
  if (!(await requireTier(interaction, "trustedFew"))) return;
  const id = interaction.customId;
  if (id.startsWith(VIEW_PREFIX)) {
    const memberId = id.slice(VIEW_PREFIX.length);
    return interaction.update(memberPanel(memberId, cachedCap(interaction, memberId)));
  }
  if (id.startsWith(REMOVE_PREFIX)) {
    const [memberId, slot] = id.slice(REMOVE_PREFIX.length).split(":");
    return interaction.update(confirmPanel(memberId, slot, cachedCap(interaction, memberId)));
  }
  const [memberId, slot] = id.slice(CONFIRM_PREFIX.length).split(":");
  const removed = cyberware.remove(memberId, slot);
  return interaction.update(memberPanel(memberId, cachedCap(interaction, memberId), removed ? "✅ Removed." : "That piece is already gone."));
}

const isCyberwareButton = (id) => id.startsWith(REMOVE_PREFIX) || id.startsWith(CONFIRM_PREFIX) || id.startsWith(VIEW_PREFIX);
const isApplySelect = (id) => id.startsWith(APPLY_PREFIX) || id.startsWith(APPLY_SLOT_PREFIX);

module.exports = { USER_SELECT_ID, components, handleUserSelect, handleApplySelect, handleButton, isCyberwareButton, isApplySelect };
