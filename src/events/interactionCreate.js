const adminButton = require("../commands/admin-button");
const menu = require("../commands/menu");
const lfg = require("../commands/lfg");
const checkin = require("../lib/hubs/menu/checkin");
const poke = require("../lib/hubs/admin/poke");
const task = require("../lib/hubs/menu/task");
const lobby = require("../lib/hubs/games/lobby");
const cardGame = require("../lib/hubs/games/cardGame");
const cardBank = require("../lib/hubs/games/cardBank");
const ron = require("../commands/ron");
const war = require("../commands/war");
const tokensPanel = require("../lib/hubs/menu/tokens");
const orderClaims = require("../lib/orders/claims");
const questBoard = require("../lib/quests/board");
const bountyFlow = require("../lib/quests/bountyFlow");
const intakeHub = require("../lib/hubs/menu/intake");
const { MessageFlags } = require("discord.js");
const { withBackButton } = require("../lib/hubs/backButton");
const { getState } = require("../lib/hubs/pendingState");

// "ab:" flows opened from /m Status's admin buttons run on the /m launcher
// message, so their "Back to menu" goes to /m, not /a.
const adminBackPrefix = (interaction) => (getState(interaction.message?.id).fromMenu ? menu.MAIN_PREFIX : adminButton.MAIN_PREFIX);

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    try {
      if (interaction.isChatInputCommand() || interaction.isMessageContextMenuCommand()) {
        const command = interaction.client.commands.get(interaction.commandName);
        if (!command) return;
        await command.execute(interaction);
        return;
      }

      if (interaction.isButton()) {
        // "poke:" buttons live on a standalone DM message, not a hub launcher
        // — they aren't scoped under "ab:"/"mn:" like everything else.
        if (interaction.customId === poke.CHECKIN_BUTTON_ID) return await poke.handleCheckinButton(interaction);
        if (interaction.customId === poke.LATER_BUTTON_ID) return await poke.handleLaterButton(interaction);
        if (interaction.customId === poke.NEVER_BUTTON_ID) return await poke.handleNeverButton(interaction);
        // Missed-checkin alert's one-click poke button — long-lived like the
        // three above, but clicked by an admin in adminAlerts, not the poked
        // agent in their own DM. Encodes the target's discord id.
        if (interaction.customId.startsWith(poke.MISSED_POKE_BUTTON_ID)) return await poke.handleMissedCheckinPokeButton(interaction);

        // "task:" buttons live on a task's summary/confirm messages, which
        // can outlive any hub flow by weeks — same reasoning as "poke:"
        // above. Order matters: the confirm/cancel/select checks are more
        // specific than their bare "task:complete:"/"task:reminder:" prefixes
        // and must come first.
        if (interaction.customId.startsWith("task:priority:")) return await task.handlePriorityButton(interaction);
        if (interaction.customId.startsWith("task:complete:confirm:")) return await task.handleCompleteConfirm(interaction);
        if (interaction.customId.startsWith("task:complete:cancel:")) return await task.handleCompleteCancel(interaction);
        if (interaction.customId.startsWith("task:complete:")) return await task.handleCompleteButton(interaction);
        if (interaction.customId.startsWith("task:reminder:cancel:")) return await task.handleReminderCancel(interaction);
        if (interaction.customId.startsWith("task:reminder:")) return await task.handleReminderButton(interaction);

        // "game:" buttons live on a game's lobby/round/reveal messages, same
        // "outlives any hub flow" reasoning as "task:" above — most-specific
        // prefix first throughout.
        if (interaction.customId.startsWith("game:cancel:confirm:")) return await lobby.handleCancelConfirm(interaction);
        if (interaction.customId.startsWith("game:cancel:cancel:")) return await lobby.handleCancelCancel(interaction);
        if (interaction.customId.startsWith("game:cancel:")) return await lobby.handleCancelButton(interaction);
        if (interaction.customId.startsWith("game:join:")) return await lobby.handleJoin(interaction);
        if (interaction.customId.startsWith("game:leave:")) return await lobby.handleLeave(interaction);
        if (interaction.customId.startsWith("game:start:")) return await lobby.handleStart(interaction);
        if (interaction.customId.startsWith("game:submit:write:")) return await cardGame.handleSubmitWriteButton(interaction);
        if (interaction.customId.startsWith("game:submit:")) return await cardGame.handleSubmitButton(interaction);
        if (interaction.customId.startsWith("game:vote:")) return await cardGame.handleVoteButton(interaction);
        if (interaction.customId.startsWith(cardBank.SAVE_BUTTON_ID)) return await cardBank.handleSaveButton(interaction);

        // "war:" buttons live on a /war panel and carry what they need
        // themselves (see commands/war.js), so they work after a restart.
        if (interaction.customId.startsWith("war:")) return await war.handleButton(interaction);

        // "tok:" buttons live on a /m Tokens panel, which can be public and
        // outlive pendingState -- they carry the owner's id themselves.
        // Only a private panel (the /m launcher itself) gets "Back to menu"; a
        // public one isn't attached to anyone's menu.
        if (interaction.customId.startsWith("tok:")) {
          if (interaction.message.flags.has(MessageFlags.Ephemeral)) withBackButton(interaction, menu.MAIN_PREFIX);
          return await tokensPanel.handleButton(interaction);
        }

        // "ord:" buttons: a manual order's "I did it" on its announcement,
        // and Approve/Deny on the claim in adminAlerts. Long-lived; they carry
        // the order (and member) ids themselves.
        if (interaction.customId.startsWith("ord:")) return await orderClaims.handleButton(interaction);

        // "qst:" buttons: the public quest board, the private screens it opens,
        // and claim reviews in adminAlerts or a poster's DM. Long-lived; they
        // carry their own ids. Only a private screen gets "Back to menu".
        if (interaction.customId.startsWith("qst:")) {
          if (interaction.message?.flags.has(MessageFlags.Ephemeral)) withBackButton(interaction, menu.MAIN_PREFIX);
          if (bountyFlow.isBountyComponent(interaction.customId)) return await bountyFlow.handleButton(interaction);
          if (questBoard.isReviewButton(interaction.customId)) return await questBoard.handleReview(interaction);
          if (interaction.customId.startsWith(questBoard.ACCEPT_PREFIX)) return await questBoard.handleAccept(interaction);
          if (interaction.customId.startsWith(questBoard.DROP_PREFIX)) return await questBoard.handleDrop(interaction);
          if (interaction.customId === questBoard.MY_QUESTS_ID) return await questBoard.handleMyQuests(interaction);
          if (interaction.customId === questBoard.ADD_LIST_ID) return await questBoard.handleAddList(interaction);
          if (interaction.customId.startsWith(questBoard.CLAIM_PREFIX)) return await questBoard.handleClaimButton(interaction);
          return;
        }

        // Hub menus: every screen with components gets "Back to menu" (see
        // lib/hubs/backButton.js) -- one wrap here instead of one per flow.
        if (interaction.customId.startsWith("ab:")) withBackButton(interaction, adminBackPrefix(interaction));
        if (interaction.customId.startsWith("mn:")) withBackButton(interaction, menu.MAIN_PREFIX);
        if (interaction.customId.startsWith("lfg:")) withBackButton(interaction, lfg.MAIN_PREFIX);
        if (interaction.customId.startsWith("ron:")) withBackButton(interaction, ron.MAIN_PREFIX);

        if (interaction.customId.startsWith(adminButton.MAIN_PREFIX)) return await adminButton.handleButton(interaction);
        if (interaction.customId.startsWith("ab:")) return await adminButton.handleOtherButton(interaction);
        if (interaction.customId.startsWith(menu.MAIN_PREFIX)) return await menu.handleButton(interaction);
        if (interaction.customId.startsWith("mn:")) return await menu.handleOtherButton(interaction);
        if (interaction.customId.startsWith(lfg.MAIN_PREFIX)) return await lfg.handleButton(interaction);
        if (interaction.customId.startsWith("lfg:")) return await lfg.handleOtherButton(interaction);
        if (interaction.customId.startsWith(ron.MAIN_PREFIX)) return await ron.handleMainButton(interaction);
        if (interaction.customId.startsWith(ron.VIEW_PREFIX)) return await ron.handleViewButton(interaction);
        if (interaction.customId.startsWith(ron.GRADE_PREFIX)) return await ron.handleGradeButton(interaction);
        return;
      }

      if (interaction.isStringSelectMenu() || interaction.isUserSelectMenu() || interaction.isChannelSelectMenu()) {
        // Long-lived, like the "task:"/"game:" buttons above — not scoped to "ab:"/"mn:".
        if (interaction.customId.startsWith("task:reminder:select:")) return await task.handleReminderSelect(interaction);
        if (interaction.customId.startsWith(cardGame.SUBMIT_SELECT_ID)) return await cardGame.handleSubmitSelect(interaction);
        if (interaction.customId.startsWith(cardGame.VOTE_SELECT_ID)) return await cardGame.handleVoteSelect(interaction);
        if (interaction.customId.startsWith(cardBank.SAVE_SELECT_ID)) return await cardBank.handleSaveSelect(interaction);
        if (interaction.customId === ron.MISSION_SELECT_ID) return await ron.handleMissionSelect(withBackButton(interaction, ron.MAIN_PREFIX));
        // The /war node dropdown carries nothing but the node, so it works after a restart too.
        if (interaction.customId.startsWith("war:")) return await war.handleSelect(interaction);

        if (interaction.customId.startsWith("qst:")) {
          if (interaction.message?.flags.has(MessageFlags.Ephemeral)) withBackButton(interaction, menu.MAIN_PREFIX);
          if (interaction.customId === questBoard.PICK_ID) return await questBoard.handlePick(interaction);
          if (interaction.customId === questBoard.ADD_PICK_ID) return await questBoard.handleAddPick(interaction);
          if (bountyFlow.isBountyComponent(interaction.customId)) return await bountyFlow.handleSelect(interaction);
          return;
        }

        // "tok:" picker on a My roles panel; same Back-to-menu rule as the "tok:" buttons.
        if (interaction.customId.startsWith("tok:")) {
          if (interaction.message.flags.has(MessageFlags.Ephemeral)) withBackButton(interaction, menu.MAIN_PREFIX);
          return await tokensPanel.handleSelectMenu(interaction);
        }
        if (interaction.customId.startsWith("ab:")) return await adminButton.handleSelectMenu(withBackButton(interaction, adminBackPrefix(interaction)));
        if (interaction.customId.startsWith("mn:")) return await menu.handleSelectMenu(withBackButton(interaction, menu.MAIN_PREFIX));
        if (interaction.customId.startsWith("lfg:")) return await lfg.handleSelectMenu(withBackButton(interaction, lfg.MAIN_PREFIX));
        return;
      }

      if (interaction.isModalSubmit()) {
        // Checkin's modal is shared between /menu's Checkin button and a
        // poke DM's "Check in now" button — neither is under "ab:"/"mn:",
        // so it's checked directly rather than via either hub's MODAL_IDS.
        if (interaction.customId === checkin.MODAL_ID) return await checkin.handleModalSubmit(interaction);
        if (interaction.customId === ron.MODAL_ID) return await ron.handleModalSubmit(withBackButton(interaction, ron.MAIN_PREFIX));
        // "game:submit:modal:" embeds the game's own id, so unlike every
        // other modal in this bot it isn't a single fixed id checked via a
        // hub's MODAL_IDS array — it's a prefix check, same reasoning as the
        // "game:" buttons above.
        if (interaction.customId.startsWith(cardGame.SUBMIT_MODAL_ID)) return await cardGame.handleSubmitModalSubmit(interaction);
        if (interaction.customId.startsWith("ord:")) return await orderClaims.handleModalSubmit(interaction);
        if (interaction.customId.startsWith("war:")) return await war.handleModal(interaction);
        if (interaction.customId.startsWith(questBoard.CLAIM_MODAL_PREFIX)) return await questBoard.handleClaimModal(interaction);
        if (bountyFlow.isBountyComponent(interaction.customId)) {
          if (interaction.message?.flags.has(MessageFlags.Ephemeral)) withBackButton(interaction, menu.MAIN_PREFIX);
          return await bountyFlow.handleModal(interaction);
        }
        // Custom role forms opened from a /m Tokens panel; same Back-to-menu rule as the "tok:" buttons.
        if (interaction.customId.startsWith("tok:")) {
          if (interaction.message?.flags.has(MessageFlags.Ephemeral)) withBackButton(interaction, menu.MAIN_PREFIX);
          return await tokensPanel.handleModalSubmit(interaction);
        }
        // One modal per intake step, so a prefix rather than a fixed id.
        if (interaction.customId.startsWith(intakeHub.MODAL_PREFIX)) return await intakeHub.handleModalSubmit(withBackButton(interaction, menu.MAIN_PREFIX));
        if (adminButton.MODAL_IDS.includes(interaction.customId)) return await adminButton.handleModalSubmit(withBackButton(interaction, adminButton.MAIN_PREFIX));
        if (menu.MODAL_IDS.includes(interaction.customId)) return await menu.handleModalSubmit(withBackButton(interaction, menu.MAIN_PREFIX));
        return;
      }
    } catch (err) {
      // Every dispatch line above is "return await ...", specifically so
      // that ANY exception thrown anywhere downstream — sync or async, no
      // matter how many function calls deep — actually lands here instead of
      // silently escaping as an unhandled rejection. A plain "return x()"
      // (no await) lets a synchronous throw inside x() bypass this catch
      // entirely: the try block exits via normal completion the instant the
      // (already-rejected) promise is returned, so the user gets total
      // silence — Discord's own "The application did not respond" timeout —
      // instead of the fallback reply below. Confirmed by direct
      // reproduction; don't remove the "await" as a "simplification".
      console.error("Interaction handler error:", err);
      const errorReply = { content: "Something went wrong running that command.", flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(errorReply).catch(() => {});
      } else {
        await interaction.reply(errorReply).catch(() => {});
      }
    }
  }
};
