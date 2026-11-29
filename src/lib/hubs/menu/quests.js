const config = require("../../../config");
const board = require("../../quests/board");

// /m → Quests: a private copy of the quest board, with the same picker and
// bounty buttons. Its components are the board's own "qst:" ids, which act in
// place on an ephemeral screen (see quests/board.js respond()).
function start(interaction) {
  const payload = board.boardPayload();
  return interaction.update({ ...payload, content: `The live board is in <#${config.channels.questBoard}>.` });
}

module.exports = { start };
