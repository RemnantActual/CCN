// Opens the bot's SQLite file and prints { integrity, tables, users } as JSON.
// Usage: node db-check.js <dir with node_modules> <db file> [--checkpoint | --readonly]
//   --checkpoint  folds the -wal file into the main file (used on a packed copy,
//                 so the .sqlite stands on its own)
//   --readonly    safe to run while the bot has the file open
// Exit code: 0 ok, 2 integrity problem, 1 couldn't open.
const path = require("path");

const [moduleRoot, dbFile, flag] = process.argv.slice(2);
try {
  const Database = require(require.resolve("better-sqlite3", { paths: [moduleRoot] }));
  const db = new Database(path.resolve(dbFile), { fileMustExist: true, readonly: flag === "--readonly" });
  const integrity = db.pragma("integrity_check", { simple: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  const users = tables.includes("users") ? db.prepare("SELECT count(*) AS n FROM users").get().n : null;
  if (flag === "--checkpoint") db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
  console.log(JSON.stringify({ integrity, tables: tables.length, users }));
  process.exit(integrity === "ok" ? 0 : 2);
} catch (err) {
  console.log(JSON.stringify({ error: err.message }));
  process.exit(1);
}
