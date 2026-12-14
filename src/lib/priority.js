const os = require("os");

const { PRIORITY_HIGH, PRIORITY_BELOW_NORMAL } = os.constants.priority;

// The bot shares its machine with games that can hold the CPU at 100%, and
// Discord only allows 3s to answer an interaction. The bot is idle almost all
// the time, so running it above the game costs next to nothing.
function raiseSelf() {
  try {
    os.setPriority(PRIORITY_HIGH);
    console.log(`Process priority: ${os.getPriority()} (high is ${PRIORITY_HIGH})`);
  } catch (err) {
    console.warn("Couldn't raise process priority:", err.message);
  }
}

// For heavy child processes (ffmpeg, maigret): nobody's 3s window depends on
// them, so they yield to everything else.
function lowerChild(child) {
  if (!child.pid) return; // failed to spawn; the caller's error handler reports it
  try {
    os.setPriority(child.pid, PRIORITY_BELOW_NORMAL);
  } catch {
    // already exited
  }
}

module.exports = { raiseSelf, lowerChild };
