const fs = require("fs");
const path = require("path");

const raw = fs.readFileSync(path.join(__dirname, "..", "config.json"), "utf8");
const config = JSON.parse(raw);

const TIER_ORDER = ["randoms", "cognizants", "trustedFew", "council"];

module.exports = {
  ...config,
  TIER_ORDER
};
