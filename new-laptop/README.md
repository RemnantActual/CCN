# Moving the bot to a new laptop

Two double-clicks: one on the old machine, one on the new one. Day to day, everything
else is in `bot.bat` in the project folder.

| Script | Run on | What it does |
|---|---|---|
| `1-pack-old-laptop.bat` | old machine | Stops the bot, copies the project to a USB stick (skips `node_modules` and build output), checks the database copy and folds its WAL in, records what the machine had, and takes the old bot out of pm2 so two copies never run on one token. |
| `2-setup-new-laptop.bat` | new machine | Installs everything and starts the bot. See below. |

## On the new laptop

1. Copy the folder off the stick to somewhere **not synced by OneDrive**, e.g.
   `C:\Bots\CCN v0`. (A new laptop often redirects Desktop into OneDrive, and
   OneDrive locking the SQLite file while the bot writes to it can corrupt it.)
2. Double-click `new-laptop\2-setup-new-laptop.bat`. Nothing needs installing first.

Setup does, in order, and stops with a reason at the first real problem:

- **Node.js**: installs the LTS with winget if it's missing or older than 18, then
  picks it up in the same window (no reopen-and-retry).
- **Config**: validates `.env` (token shape, real snowflake IDs) and `config.json`
  (valid JSON, flags `REPLACE_WITH_*`). With no `.env`, it walks you through making one.
- **Dependencies**: `npm ci`, then actually loads `better-sqlite3` and checks the ffmpeg
  binary exists. If the native module won't load, it offers the VS C++ build tools and rebuilds.
- **Database**: integrity check, and compares the user count against what the pack recorded.
- **pm2**: installs it globally if needed.
- **maigret** (optional, for `/a` → OSINT: Username): installs Python and maigret, and
  writes the interpreter's full path to `MAIGRET_PYTHON` in `.env`, so pm2's PATH no longer matters.
- **One instance check**: confirms the old machine's bot is off.
- Registers slash commands, starts the bot, and **waits until it actually logs in**. If it
  doesn't, it tells you why (bad token, privileged intents not enabled) instead of "done".
- **Autostart**: a Task Scheduler entry that runs `scheduled-start.bat` 30s after login and,
  unlike `schtasks` defaults, still runs **on battery**.
- **Laptop checks**: offers to stop sleep on AC power, and warns if DNS goes through the
  router (the cause of the old machine's "application did not respond" outages), with the
  exact command to fix it.

Every run is logged to `new-laptop\logs\`. Re-running is safe; it skips what's already done.

Flags, if you run `lib\setup.ps1` yourself: `-Unattended` (take defaults, never prompt),
`-SkipMaigret`, `-SkipStartup`. `lib\pack.ps1` takes `-Destination <path>` and `-KeepRunning`.

## Afterwards

- **Wipe the USB stick.** It has `.env`, which holds the bot token.
- Day to day, use `bot.bat` in the project folder: start/restart, restart + register commands, stop,
  stop and remove from autostart, health check, repair autostart, recent logs.
- Windows still wants a login after a reboot before the bot comes back. Turning on
  automatic sign-in removes that step; whether that's worth it on a laptop is up to you.
