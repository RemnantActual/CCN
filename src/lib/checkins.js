const config = require("../config");

// A per-user override (users.checkin_interval_hours) beats the server-wide
// default in config.json (ccn.checkInIntervalHours). NULL/undefined means
// "no override, use the default" — 0 is intentionally still a valid override
// for admins who want a near-constant check-in requirement.
function effectiveIntervalHours(userRow) {
  const override = userRow?.checkin_interval_hours;
  return override === null || override === undefined ? config.ccn.checkInIntervalHours : override;
}

module.exports = { effectiveIntervalHours };
