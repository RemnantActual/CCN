// Bridges data between steps of a multi-step button/select/modal flow on the
// same ephemeral message. Discord component interactions don't carry
// anything from earlier steps except the message they're attached to, so
// this is the only way a later step (e.g. a modal submit) can know what was
// picked in an earlier one (e.g. a user-select). Keyed by message id, since
// every step of a given flow shares the same message. Cleared on read where
// the flow ends, and always on a timeout so an abandoned flow doesn't leak.
const store = new Map();
const TTL_MS = 10 * 60 * 1000;

function setState(messageId, patch) {
  const existing = store.get(messageId) || {};
  const next = { ...existing, ...patch };
  store.set(messageId, next);
  if (next._timer) clearTimeout(next._timer);
  const timer = setTimeout(() => store.delete(messageId), TTL_MS);
  timer.unref();
  next._timer = timer;
  return next;
}

function getState(messageId) {
  const { _timer, ...rest } = store.get(messageId) || {};
  return rest;
}

function clearState(messageId) {
  const existing = store.get(messageId);
  if (existing?._timer) clearTimeout(existing._timer);
  store.delete(messageId);
}

module.exports = { setState, getState, clearState };
