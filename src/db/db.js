const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const dbPath = process.env.DB_PATH || "./data/ccn.sqlite";
fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
db.exec(schema);

// Lightweight migration: schema.sql only handles brand-new tables via
// CREATE TABLE IF NOT EXISTS, so columns added after a table already existed
// on disk (like checkin_interval_hours) need to be bolted on here.
const userColumns = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
if (!userColumns.includes("checkin_interval_hours")) {
  db.exec("ALTER TABLE users ADD COLUMN checkin_interval_hours INTEGER");
}

// Same story for checkins: mentally/spiritually/physically/notes were added
// once Checkin grew a details modal (all nullable — a blank/skipped checkin
// still just inserts a bare row).
const checkinColumns = db.prepare("PRAGMA table_info(checkins)").all().map((c) => c.name);
for (const col of ["mentally", "spiritually", "physically", "notes"]) {
  if (!checkinColumns.includes(col)) {
    db.exec(`ALTER TABLE checkins ADD COLUMN ${col} TEXT`);
  }
}

// Same story for tasks: reminder_at was added once Task grew an optional
// reminder timer (nullable — most tasks never set one).
const taskColumns = db.prepare("PRAGMA table_info(tasks)").all().map((c) => c.name);
if (!taskColumns.includes("reminder_at")) {
  db.exec("ALTER TABLE tasks ADD COLUMN reminder_at TEXT");
}

// Same story for users.game_tags: added once /lfg shipped (nullable-in-spirit
// but NOT NULL DEFAULT '[]', same convention as vetting_checklist above).
if (!userColumns.includes("game_tags")) {
  db.exec("ALTER TABLE users ADD COLUMN game_tags TEXT NOT NULL DEFAULT '[]'");
}

// Same story for missed_checkin_alerts: channel_id/message_id were added so a
// new alert can delete the agent's previous one (nullable — older rows never
// recorded where they were posted).
const alertColumns = db.prepare("PRAGMA table_info(missed_checkin_alerts)").all().map((c) => c.name);
for (const col of ["channel_id", "message_id"]) {
  if (!alertColumns.includes(col)) {
    db.exec(`ALTER TABLE missed_checkin_alerts ADD COLUMN ${col} TEXT`);
  }
}

// cyberware_installs briefly had install-post columns; drop them from any
// database that already created the table with them.
const cyberwareColumns = db.prepare("PRAGMA table_info(cyberware_installs)").all().map((c) => c.name);
for (const col of ["downside", "post_url"]) {
  if (cyberwareColumns.includes(col)) db.exec(`ALTER TABLE cyberware_installs DROP COLUMN ${col}`);
}
// Cryo Storage arrived after chrome did. Everyone already chromed gets free
// Cryo for those slots, which is what DEFAULT 1 gives the existing rows.
if (!cyberwareColumns.includes("cryo")) db.exec("ALTER TABLE cyberware_installs ADD COLUMN cryo INTEGER NOT NULL DEFAULT 1");

// custom_roles used discord_id as its primary key (one role per member).
// Rebuild an old table into the multi-role shape, keeping every row.
const customRoleColumns = db.prepare("PRAGMA table_info(custom_roles)").all();
if (customRoleColumns.find((c) => c.name === "discord_id")?.pk) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE custom_roles_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        discord_id TEXT NOT NULL,
        role_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_edited_at TEXT
      );
      INSERT INTO custom_roles_new (discord_id, role_id, created_at, last_edited_at)
        SELECT discord_id, role_id, created_at, last_edited_at FROM custom_roles ORDER BY created_at;
      DROP TABLE custom_roles;
      ALTER TABLE custom_roles_new RENAME TO custom_roles;
    `);
  })();
}
db.exec("CREATE INDEX IF NOT EXISTS idx_custom_roles_discord_id ON custom_roles (discord_id)");

// Quests gained order types after the table first shipped.
const questColumns = db.prepare("PRAGMA table_info(quests)").all().map((c) => c.name);
if (!questColumns.includes("type")) db.exec("ALTER TABLE quests ADD COLUMN type TEXT NOT NULL DEFAULT 'manual'");
if (!questColumns.includes("target")) db.exec("ALTER TABLE quests ADD COLUMN target TEXT NOT NULL DEFAULT '{}'");

// Orders gained an optional front (the message board's faction colours) after
// the table first shipped (nullable — most orders don't set one).
const orderColumns = db.prepare("PRAGMA table_info(orders)").all().map((c) => c.name);
if (!orderColumns.includes("front")) db.exec("ALTER TABLE orders ADD COLUMN front TEXT");

module.exports = db;
