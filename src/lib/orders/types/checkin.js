// Check in: complete a CCN check-in (/m → Check in) while the order is live.
module.exports = {
  key: "checkin",
  label: "Check in",
  target: "none",
  describe: () => "Do a check-in: `/m` → **Check in**.",
  events: {
    checkin: (order, userId) => userId
  }
};
