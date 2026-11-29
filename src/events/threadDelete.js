const db = require("../db/db");

// Cleans up an orphaned task/game row if its thread gets deleted manually
// (e.g. a moderator deletes it directly from Discord's UI) rather than
// through the bot's own flow. Tasks are hard-deleted here since their own
// Mark Complete flow already deletes the row the same way. Games are just
// marked 'cancelled', not deleted — games never delete their own rows even on
// a normal end (the whole point is keeping a transcript/history), so a
// manually-deleted thread should leave the same kind of record behind, just
// flagged as cut short rather than a real finish. Cheap no-op for every
// thread that isn't a task's or game's thread.
module.exports = {
  name: "threadDelete",
  async execute(thread) {
    try {
      db.prepare("DELETE FROM tasks WHERE thread_id = ?").run(thread.id);
      db.prepare("UPDATE games SET status = 'cancelled', phase_deadline_at = NULL, updated_at = datetime('now') WHERE thread_id = ? AND status NOT IN ('finished', 'cancelled')").run(thread.id);
    } catch (err) {
      console.error("threadDelete cleanup error:", err);
    }
  }
};
