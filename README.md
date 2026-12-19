# CCN

Compulsion Canary Network: the Discord bot for **Outer Heaven [Remnant Division]**. Check-ins,
tier/vetting management, meetups, a token economy with orders, quests and bounties,
referrals, custom roles, cyberware, and a pile of everyday tools.

## Setup

1. **Create the Discord application**
   - Go to the [Discord Developer Portal](https://discord.com/developers/applications), create an application, add a Bot user, and copy the **bot token**.
   - Copy the application's **Client ID** and your server's **Guild ID** (enable Developer Mode in Discord to right-click-copy the server ID).
   - Under the bot's settings, enable the **Server Members Intent** (required to read roles for tier checks), the **Message Content Intent** (required for the DM-relay/modmail feature below), and the **Presence Intent** (required for `/lfg`'s auto-tagging — see below).
   - The bot also uses the non-privileged Guild Voice States (voice-time orders/quests), Guild Message Polls (poll-vote orders/quests) and Guild Invites (referrals) intents; nothing to toggle for those.
   - Invite the bot to your server with the `bot` and `applications.commands` scopes and at least: Send Messages, Embed Links, Attach Files, Read Message History, Create Private Threads (Task in `/m`, the DM-relay threads), Send Messages in Threads, Manage Roles (Rank, reward roles, custom roles, divider roles), Manage Messages (Purge Channel and Encryption in `/a`), and Manage Server (referrals need it to read invite use counts).
   - Make sure the bot's role is positioned **above** all four tier roles, every reward role, and every divider role in your server's role list, or it won't be able to assign/remove them.
   - In the Developer Portal's Installation settings, enable **User Install** as well as Guild Install if you want `/m` usable in DMs and other servers (see below).

2. **Install dependencies** (already done if you ran this from the project setup):
   ```bash
   npm install
   ```

3. **Configure environment** — create a `.env` file in the project root (it's gitignored) with your values:
   ```
   DISCORD_TOKEN=your-bot-token
   CLIENT_ID=your-application-client-id
   GUILD_ID=your-server-id
   DB_PATH=./data/ccn.sqlite
   PURGE_ALL_CHANNELS_PHRASE=some-random-string-only-council-knows
   # Optional: the Python that has maigret installed, if it isn't the `python` on pm2's PATH
   MAIGRET_PYTHON=
   # Optional: lets /a -> Site update the message board page (see Website below)
   SITE_GITHUB_TOKEN=
   # Optional: posts /war moves (see The war below); falls back to SITE_GITHUB_TOKEN
   WAR_GITHUB_TOKEN=
   ```
   `GUILD_ID` is the home server: guild-scoped commands register there, and home-only tools (Task, Tokens, Cyberware, Quests) only appear in `/m` when it's run there.
   `PURGE_ALL_CHANNELS_PHRASE` gates the "all channels" scope of Purge Channel (see below) — anyone who knows it and holds Council can wipe every text channel in the server, so treat it like a secret and hand it out sparingly. It's optional in the sense that the bot runs fine without it, but leaving it unset **disables** the all-channels purge outright (fails closed) rather than leaving it reachable with no gate.

4. **Configure roles/channels** — edit `config.json` and replace every `REPLACE_WITH_*` placeholder with the real Discord role/channel IDs:
   - `roles.randoms` / `cognizants` / `trustedFew` / `council` — your four tier roles
   - `channels.adminAlerts` — a private text channel (Trusted Few/Council only) where missed check-in alerts are posted
   - `channels.quotes` — a public text channel where messages sent via the **Quote** right-click action (see below) are posted
   - `channels.orders` — where `/a` → Order posts order announcements and end-of-order summaries
   - `channels.tokenLog` — a private channel that logs every `/a` → Tokens grant/remove
   - `channels.checkins` — a private channel (as private as `adminAlerts`: check-ins carry members' mental/spiritual/physical notes) where submitted check-ins are posted; falls back to `adminAlerts` if unset
   - `channels.questBoard` — where the live Quest Board message lives (best as a read-only channel so the board stays on top)
   - `channels.announcements` — where new YouTube uploads from `/a` → YouTube Uploads are announced
   - `channels.gameAlerts` — where unrecognized "Playing X" games are reported (falls back to `adminAlerts`)
   - `quests.ranks` — the minimum tier for each quest rank (S/A/B/C/D), and `quests.maxOpenBountiesPerMember`
   - `tokens.emojis` — the seven token emojis (`name` + `id`), already filled in for the server's `:RedToken:` … `:FullSpectrumToken:`
   - `rewards` — the rewards list for `/m` → Tokens → Rewards (see **Tokens & Orders** below for the shape)
   - `customRoles` — `dividerRoleId` / `floorRoleId` (the "Custom Roles" and "Special Roles" divider roles that custom roles are kept between) and `editCost` (default 1 Full Spectrum); see **Custom Roles** below
   - `dividerRoles` — divider roles every new member is given on join (category separators in the member list)
   - `cyberware` — `maxInstalls`, `maxInstallsByTier` and the `catalog`; see **Cyberware** below
   - `vettingChecklist` — the checklist items `/a` → Vetting and `/m` → Status show
   - `gameTags` / `gameTagAliases` — the games `/lfg` knows, and alternate names Discord's presence may report for them
   - `channels.declassified` / `secret` / `topSecret` are no longer read by any command (they were case-file routing channels; case files have been removed) — leave them or delete them from `config.json`, either is fine
   - `ccn.checkInIntervalHours` — server-wide default for how often agents are expected to check in (default 24h). Trusted Few+ can override this per agent at runtime with Checkins → Set interval (in `/a`), no restart required — see below.
   - `ccn.sweepCronExpression` — how often the bot checks for missed check-ins (default hourly: `0 * * * *`)

5. **Register slash commands** (run again any time you add/change a command):
   ```bash
   npm run deploy-commands
   ```
   Registers guild-scoped commands (instant) plus any command exporting `global: true` (currently `/m`, **Quote**, **Steal Emojis/Stickers/GIFs** and `/steal-emoji`) via Discord's global endpoint, which can take up to an hour to propagate to every client after a deploy.
6. **Run the bot**
   - For local testing: `npm start`
   - For a persistent process that survives crashes: `npm run pm2:start`

7. **Run the tests** (optional): `npm test` runs the `node:test` suites in `test/`.

## Moving to another machine (USB transfer)

**Use the [`new-laptop/`](new-laptop/README.md) folder**: `1-pack-old-laptop.bat` on the
old machine, `2-setup-new-laptop.bat` on the new one (it installs Node itself, verifies the
bot actually logs in, and sets up autostart that works on battery). Don't copy `node_modules` (it holds
`better-sqlite3` compiled for this machine); the pack script skips it, and setup rebuilds it.

## Day to day: `bot.bat`

Double-click **`bot.bat`** in the project folder for a numbered menu:

1. **Start / restart**
2. **Restart + register slash commands**: after adding or changing a command
3. **Stop**: comes back after a reboot
4. **Stop and remove from autostart**: stays off until you pick 1
5. **Health check**: read-only; tools, deps, `.env`, DB integrity, pm2 status, autostart, power, DNS
6. **Repair autostart**: re-registers the start-at-login task (runs on battery); asks for admin
7. **Recent logs**

`scheduled-start.bat` is the one other `.bat` in the root: Task Scheduler runs it at login
(`pm2 resurrect`), so don't run it by hand. It finds Node and pm2 itself, so it needs no editing
after a move.

## Keeping it running (pm2 on Windows)

`pm2` (installed globally by setup) restarts the bot if it crashes. After a reboot, the
`CCN-Bot-Resurrect` Task Scheduler entry runs `scheduled-start.bat` 30 seconds after you log
in, which runs `pm2 resurrect` to bring back whatever was last saved with `pm2 save` (every
`bot.bat` option saves for you). Setup registers that task, and `bot.bat` option 6 repairs it.

From a terminal, the same things `bot.bat` does:

```bash
npm run pm2:logs           # tail logs
npm run pm2:restart        # restart after a code change
npm run pm2:stop           # stop the bot
pm2 list                   # see process status
```

## Commands

Most commands are grouped into two button-driven hubs rather than being separate
slash commands — pick a hub, click a button for the action you want, and any
further input (who, what, etc.) is collected via Discord's own select menus and
modals on that same message. Both hub launcher messages are ephemeral, so the
buttons are only visible/clickable to whoever ran the command. Each hub lays its
buttons out one colour-coded row per category, with a **Back to menu** button on
every flow.

**`/m`** — everyday commands, open to all agents. Registered globally and
user-installable, so it also works in DMs, group DMs and other servers; outside the
home server the home-only tools (Task, Tokens, Cyberware, Quests) are hidden.
- 🟩 **User:** Checkin, Status, Tokens, Cyberware, Task
- 🟦 **Tools:** Convert, Random, Dice
- ⬛ **Ciphers:** Pigpen, Binary, Cursed Text
- 🟥 **Oracle:** Tarot: HEXCODE, Tarot: AUDIT, Bible Verse, Revelation
- ⬛ **Extras:** Quests, SCP Lookup, Random Paper, Report a Bug/Issue

In detail:
- **Checkin** — confirm you're fine (CCN)
- **Convert** — convert an uploaded audio/video file to a different format via `ffmpeg` (bundled through `ffmpeg-static`, no system install needed — see `src/lib/convert.js`). Attach the file as `/m`'s optional `file` option *before* picking Convert (Discord modals can't take file uploads, so it has to come in at the top level); then pick the target format from a dropdown. Supported: `mp3`, `wav`, `ogg`, `flac`, `m4a`, `aac`, `mp4`, `webm`, `mov`, `mkv`, `gif`. Input capped at 200MB, output at 25MB (Discord's default upload limit). Posted publicly, same as the original standalone command.
- **Random** — posts a random entry from a premade pool (`src/lib/phrases.js`) — text phrases or meme images (from `assets/memes/`). Posted publicly, same as the original.
- **Random Paper** (see `src/lib/hubs/menu/paper.js`) — pick a pool, then posts a random paper (title link + topic) publicly, same as Random. **Any Topic** draws from all of [Papers We Love](https://github.com/papers-we-love/papers-we-love); **Mind & Body** draws from its affective computing, brain-computer interface, biocomputing and computational creativity papers plus Turing's "Computing Machinery and Intelligence", plus 15 hand-picked free-to-read papers it doesn't carry (philosophy of mind, consciousness science, meditation research, body & emotion) hardcoded in `paper.js`. The list is a static snapshot in `src/lib/papers.json` (336 papers across 72 topics), not a live fetch.
- **Status** — your current tier + vetting checklist. Trusted Few+ additionally get a user-select to view another agent's status instead.
- **Task** — set up a to-do open to any agent (see `src/lib/hubs/menu/task.js`): pick other participants (multi-select, or an explicit "Just me" button for a solo task), then a modal for a title and optional description. Creates a **private** thread under whichever channel the command was run in, adds the creator plus every selected participant, and posts a summary embed with buttons for **Notice / Alert / High-Priority Alert / CRITICAL / Mark Complete / Set Reminder**. Only the task's creator or a Council member can change its priority, mark it complete, or set/cancel its reminder — everyone else gets an ephemeral rejection. Escalating to High-Priority Alert or CRITICAL also posts an `@mention`-everyone line in the thread; Notice/Alert just update the embed quietly. **Set Reminder** is entirely optional: pick a duration from a dropdown (15 minutes up to 7 days) and, once it fires, everyone on the task gets pinged in-thread — it's a one-shot (picking a new duration replaces the old one, and there's a Cancel option once one's set), delivered by a per-minute cron sweep (`runTaskReminderSweep` in `src/lib/scheduler.js`) reading a DB-persisted `reminder_at` column, so it survives a bot restart between being set and firing. **Marking complete deletes the thread** (after an explicit confirm/cancel step, since that's irreversible) and removes the task's database row; a `threadDelete` listener also cleans up the row if the thread is ever deleted manually instead. The buttons on the summary message work for as long as the task exists — they encode the task's own id rather than relying on the short-lived state used during creation, so they're still fully functional whether clicked a minute or a month after the task was made.
- **Report a Bug/Issue** (see `src/lib/hubs/menu/bugReport.js`) — a modal for a short summary and optional details, posted as an attributed embed to the admin alerts channel. No database record and no status tracking — a fire-and-forget notification, same shape as Poke's "later"/"never" responses.
- **Dice** (see `src/lib/hubs/menu/dice.js`; formerly the standalone `/dice` command) — pick how many dice (1–20) from a dropdown, then a die type (d4/d6/d8/d10/d12/d20/d100). Posted **publicly**: each individual roll is shown alongside the total (e.g. `rolled 3d6: [4, 1, 6] **11**`), not just the total, so a roll can't be taken on faith.
- **Pigpen** (see `src/lib/hubs/menu/pigpen.js`, cipher in `src/lib/pigpen.js`) — **Encrypt** or **Decrypt** via a modal: turns text into Pigpen cipher glyphs and back. The same cipher `/a` → Encryption uses for its transcripts. Ephemeral.
- **Binary** (see `src/lib/hubs/menu/binary.js`) — **Text → Binary** or **Binary → Text** via a modal. Text is encoded as UTF-8, one space-separated 8-bit group per byte, so emoji round-trip too; decoding accepts groups with or without spaces and rejects anything that isn't whole bytes of 0s and 1s. Results too long for one message come back as a `.txt` file. Ephemeral.
- **Cursed Text** (see `src/lib/hubs/menu/cursedText.js`) — Zalgo text like lingojam.com/CursedText: pick **Mild**, **Cursed** or **Unhinged**, type up to 300 characters, and get it back covered in random Unicode combining marks. Returned as plain text (not a code block) so it copies cleanly. If the result would pass Discord's 2000-character cap, the intensity is scaled down until it fits. Ephemeral.
- **Tarot: HEXCODE** / **Tarot: AUDIT** (see `src/lib/hubs/menu/tarot.js`, draw logic in `src/lib/tarot.js`, deck data in `src/lib/tarotDecks.json`) — two buttons, one per deck: **HEXCODE** is a traditional tarot (Rider-Waite-Smith names and meanings); **THE AUDIT** is the World's Record deck, shown with the traditional name in brackets. Pick a spread (Past / Present / Future, Situation / Obstacle / Advice, or Mind / Body / Soul), then a modal takes an optional question (leave blank for an open reading). Draws three distinct cards from the full 78, each independently upright or reversed 50/50, via `crypto.randomInt` rather than `Math.random`. **Ephemeral** by default (only you see your reading; run `/m public:True` to post it): an embed written for people who don't know tarot: each card gets a plain sentence for its position (e.g. "Right now: this card landed upside down, which points to **instability**."), the footer explains ▲ right side up / ▼ upside down, and a short plain-English "Reading" line covers patterns (multiple Majors, a repeated suit and what it's about, how many landed upside down), and the three card images attached. Images live in `assets/tarot/<deck>/NN.jpg` with a pre-rotated `NN_r.jpg` for reversed draws, so no image library is needed.
- **Bible Verse** (see `src/lib/hubs/menu/verse.js`) — a random well-known verse, World English Bible (public domain). The 150 references are hand-picked; their text in `src/lib/verses.json` was pulled verbatim from [bible-api.com](https://bible-api.com) once, not typed by hand, so no live fetch at click time. **Ephemeral** by default (replaces the `/m` launcher, only you see it); `/m public:True` posts it to the channel.
- **Revelation** (see `src/lib/hubs/menu/revelation.js`) — mixes Tarot and Bible Verse. Pick a depth: **Hint** (1 card) or **Full** (3 cards, Past / Present / Future, with the same plain-English "Reading" notes as Tarot). Each card comes from its own randomly chosen deck (HEXCODE or THE AUDIT, labelled per card; never the same traditional card twice in one reading; upright/reversed 50/50, images attached), plus a random verse from `src/lib/verses.json`. **Ephemeral** by default; `/m public:True` posts it.
- **SCP Lookup** (see `src/lib/hubs/menu/scp.js`) — a modal for an SCP number (`173`, `SCP-049`, `3000-EX`, `173-J`…), then a live lookup on the SCP Wiki: object class, nickname, a link and whatever else the page yields. Scraped at click time (Wikidot has no content API), so it's best-effort: missing pieces are left off the embed rather than failing the lookup. Posted publicly, same as Random.
- `/help` — list commands available to you

- **Tokens** (home server only, see `src/lib/hubs/menu/tokens.js`) — your token balance by tier and your referral stats (see **Referrals** below), plus a button for each fusion (lit up only when you can afford it), a **Rewards** list to redeem from, and **My role(s)** once you own a custom role. Respects `/m public:True` (posts the panel for everyone to see); either way only you can press its buttons — anyone else gets a short ephemeral refusal. See **Tokens & Orders** below.

**`/ron`** (see `src/commands/ron.js`) — a Ready or Not mission log, open to everyone, ephemeral. **📝 Log a Run**: pick the mission (the 18 base-game missions plus Custom/Other), then the grade (A–F), then a modal for squad, time (`M:SS`), roster and difficulty/modifiers; the logged run comes back as an embed. **📊 View Runs**: **🕒 Recent History** (last 10 runs), **🏆 Leaderboard** (best grade, then best time, per mission), or **👤 My Stats**. Runs are stored in `ron_runs`.

**`/lfg`** (see `src/commands/lfg.js` and `src/lib/hubs/lfg/gameTags.js`) — an ephemeral "looking for group" menu, open to everyone. Three buttons:
  - **My Games** — a multi-select of every game in `config.json`'s `gameTags` list, pre-checked with whatever you're currently tagged with; submitting replaces your tag list wholesale with the new selection (`users.game_tags`, a JSON array of the tag strings themselves — unlike `vetting_checklist`, which stores indices, this stores strings so a future edit to `gameTags` can never silently corrupt someone's existing tags).
  - **Find Players** — a single-select of the same list; picking one replies with every agent currently tagged with that game, or a note that nobody's tagged it yet.
  - **Surprise Me** — picks one of your own tagged games at random ("can't decide what to play" button). A note to pick My Games first if you have none tagged.
  Tags are also set **automatically**: the bot watches everyone's Discord presence ("Playing X" / Rich Presence) and silently adds a matching game to their tags the moment it's seen — this is additive only (a tag means "a game you play", not "currently playing", so it's never removed automatically) and silent (no DM/confirmation). Matching is exact-normalized (strips `™®©`, case/whitespace, and clip-recorder suffixes like Medal's "Valorant with Medal") against `gameTags` plus any `gameTagAliases` you've defined, not fuzzy — so a name Discord reports differently than your curated spelling (a launcher name, an edition suffix) won't auto-match until you add it as an alias. Whenever an unrecognized "Playing X" is seen, it's reported **once** (ever — persisted in the `unmatched_game_activities` table, not just in-memory, so a restart doesn't cause a repeat) to `adminAlerts`, naming the game and who was seen playing it, so you know what to add — posted to `channels.gameAlerts` (falls back to `adminAlerts` if unset). A startup sweep also backfills tags for anyone already mid-game when the bot restarts, best-effort (only already-cached members/presences).

**Quote** (see `src/commands/quote.js`) — a message context-menu command, not a slash command: right-click (or long-press on mobile) any message → Apps → **Quote**. Open to everyone, no tier check. Posts an embed to `channels.quotes` with the original author's name/avatar, the message text, a jump link back to it, and who quoted it in the footer — plus the first image attachment, if any (Discord embeds only support one). Rejected up front (ephemeral, nothing posted) if the message has neither text nor an attachment to show. Confirmation is ephemeral either way, so only the person who ran it sees whether it succeeded. Registered **globally** rather than guild-scoped (exports `global: true`, see `deploy-commands.js` below) — unlike every other command here, a fresh deploy can take up to an hour to show up everywhere instead of being near-instant.

**Steal Emojis/Stickers/GIFs** (see `src/commands/stealMessage.js`, logic in `src/lib/steal.js`) — right-click any message → Apps → **Steal Emojis/Stickers/GIFs**. Open to everyone. Replies ephemerally with downloadable files for every custom emoji in the text *and* its reactions, every sticker (PNG/APNG → `.png`, GIF → `.gif`, Lottie → `.json`), every uploaded `.gif`, and every GIF embed (Tenor/Giphy links are rewritten to the real `.gif`; anything else falls back to the embed's `.mp4`). Capped at 10 files (Discord's attachment limit); if the upload fails, it replies with plain links instead. `/steal-emoji` does the same from pasted emoji and/or a `message_link` (the link only works for channels the invoker can read). Both registered **globally**.

**`/a`** — admin actions, Trusted Few+ (button list is filtered to what the invoker's tier actually allows, and a category left empty is dropped; every action also re-checks the invoker's live tier server-side at the point of use, not just when building the button list):
- 🟦 **Users:** Checkins, Rank, Vetting, Meetup, Game Tags
- 🟩 **Economy:** Tokens, Cyberware, Order, Quests (see the sections below)
- ⬛ **Comms** (Council only): Council Contact, Echo, Announcement, OSINT: Username, YouTube Uploads
- 🟥 **Moderation:** Warn, Purge DMs (Council), Purge Channel (Council), Enable/Disable Encryption
- ⬛ **Website** (Council only): Site

In detail:
- **Checkins** — one button for everything check-in related. Pick an agent to see their check-in history and window, with **Set interval** and **👉 Poke** buttons under it, or press the button for the full overview. The overview lists every check-in-eligible agent (overdue first) and adds a **👉 Poke** button for each overdue agent (capped at 20, Discord's row/button limit — a note says so if there were more), reusing the same DM-sending logic as the missed-checkin alert's poke button: one click sends the reminder, then that button alone turns into a disabled green **✅ Poked** (or a disabled red failure note if their DMs are closed) — every other agent's button is untouched. A **Done** button at the bottom closes the overview out.
  - **Set interval** — a modal with one field (blank = view current, `clear` = reset to server default, a number 1–8760 = set a custom window in hours).
  - **👉 Poke** — a modal for an optional custom note. DMs them a reminder to run `/m` → Checkin.
- **Meetup** — user-select for the agent, then a modal for contact description and an optional code phrase (blank = auto-generated). Details are DM-only, never posted to a channel.
- **Rank** (see `src/lib/hubs/admin/rank.js`) — replaces the old separate Promote and Demote buttons. Opens with every member grouped by their current rank (highest first; lower groups collapse to "+N more" if the list outgrows one message), then a user-select for the agent and a dropdown of the other ranks, each marked ⬆️ Promote or ⬇️ Demote. Promotions apply immediately and DM the agent. Demotions (to any lower rank) first ask for a **required** reason (modal, up to 500 characters), which is DMed to the agent and reported to the admin alerts channel. The agent's rank is re-read from their live Discord roles at apply time. Only **Council** can move someone into or out of Council. Also reachable from `/m` → Status → Rank with the agent already picked.
- **Warn** (see `src/lib/hubs/admin/warn.js`) — a lighter step before a demotion: user-select, then a **required** reason (modal). DMs the agent (plain text, matching every other DM this bot sends — Rank, Poke, Meetup) with the reason and their running warning count ("this is warning #N for you"), and reports an embed to the admin alerts channel with the same count. The count is derived by counting rows in the new `warnings` table at read time rather than a synced counter, so there's nothing that can drift out of sync. No role changes, no tier check beyond Trusted Few+ — purely a documented, DMed warning.
- **Vetting** — user-select, then a dropdown for the checklist item, then buttons to mark it complete or incomplete.
- **Game Tags** (see `src/lib/hubs/admin/gameTags.js`) — lets an admin set or correct another agent's game tags directly, for when self-tagging or presence auto-tagging (see `/lfg` above) missed or got something wrong: user-select, then the same multi-select `/lfg`'s My Games uses, pre-checked with that agent's current tags. Submitting replaces their tag list wholesale (same full-replace semantics as self-editing) and DMs the agent that an admin updated their tags.
- **Council Contact** (Council only) — user-select, then a modal for the message. Optionally attach an image as `/a`'s `image` option before picking this, same reasoning as `/m`'s Convert file.
- **Purge DMs** (Council only) — buttons for "purge all known agents" or "purge one agent" (with a user-select), either way followed by an explicit red confirm/cancel step before anything is deleted. Permanently deletes every message CCN itself has ever sent in DMs — never the human's side of the conversation, never anything server-side. Irreversible.
- **Purge Channel** (Council only, see `src/lib/hubs/admin/purgeChannel.js`) — the most destructive action in the bot: unlike Purge DMs, this deletes real message history from **anyone**, not just CCN's own messages. Pick a scope (one standard text channel via a channel-select, or **all** standard text channels in the server), then which content types count as purge targets from a multi-select dropdown — **Text messages**, **Photos / images**, **Videos**, **Stickers**, **Voice messages**, **CCN's own messages** (anything the bot posted, embeds included — nobody else's), **CCN check-in posts only** (check-in embeds, missed-check-in alerts, and poke-reply embeds) (any combination, Text pre-checked — uncheck it if you only want CCN's posts gone). A single channel is gated by the usual red Confirm/Cancel buttons; **all channels** additionally opens a modal asking you to type a confirmation phrase that isn't shown anywhere in the UI — it has to match `PURGE_ALL_CHANNELS_PHRASE` in `.env` exactly, and a wrong guess (or the env var being unset) deletes nothing and reports the attempt to the admin alerts channel. Messages under two weeks old are removed via Discord's bulk-delete endpoint; anything older has to be deleted one at a time (Discord's own limitation), so a full-history purge of an old or busy channel — especially with "all channels" — can legitimately take a long time; results are posted back to the admin alerts channel regardless of whether the original interaction is still valid by the time it finishes. The admin alerts channel itself is excluded from "all channels" sweeps — except when **CCN check-in posts only** is the sole type picked, since missed-check-in alerts live there. Requires the bot have **Manage Messages** in whatever channel(s) it's purging — channels it can't manage in are skipped (reported, not silently dropped) rather than attempted. Irreversible.
- **Echo** (Council only, see `src/lib/hubs/admin/echo.js`) — pick a channel via a channel-select, then a modal for a message (up to 2000 characters, Discord's own message cap), and CCN posts it verbatim in that channel as itself — no attribution, no embed, just the raw text. No confirm step (unlike the purge actions, this isn't destructive — a bad echo can just be deleted by hand afterward) and no mention restrictions (whatever's typed is sent exactly as typed, including any `@` mentions it contains). Requires the bot have **Send Messages** in the target channel.
- **Announcement** (Council only, see `src/lib/hubs/admin/announce.js`) — Echo's structured counterpart: channel-select, then a dropdown for the embed color (purple default, plus blue/green/gold/orange/red/grey), then a modal for a title and body instead of raw text, posted as an embed ("📢 Announcement" footer, no personal attribution — same anonymity principle as Echo, just embed-shaped). Requires both **Send Messages and Embed Links** in the target channel — Echo only needs the former since it sends plain content, but a missing Embed Links permission would silently drop an embed.
- **OSINT: Username** (Council only, see `src/lib/hubs/admin/osintUsername.js`) — a modal for a username, then runs [maigret](https://github.com/soxoj/maigret) against its top 500 sites (usually 1–3 minutes) and replies ephemerally with every site the username was found on, plus maigret's full HTML report as an attachment. Matches are by username only, not confirmed identity. Every search is logged to `adminAlerts` (who searched what), and only one search runs at a time. Requires Python with `pip install maigret` on the bot's machine — set `MAIGRET_PYTHON` in `.env` if the `python` on pm2's PATH isn't the one maigret is installed into.
- **Enable / Disable Encryption** (Trusted Few+, see `src/lib/hubs/admin/encryption.js`) — one toggle slot whose label depends on the channel `/a` was run in. **Enable** posts a public "encryption enabled" notice; everyone keeps talking normally. **Disable** (in the same channel) posts a Pigpen-encrypted transcript of every human message since the notice — images/files/voice/stickers become `[image]`/`[file]`/`[voice]`/`[sticker]` placeholders — then deletes the originals and the notice. Decrypt any line with `/m` → Pigpen → Decrypt. Pigpen hides text from a glance, it is not real security. Long logs (over ~15k chars) are attached as `encrypted-log.txt`. Session state lives in the `encryption_sessions` table, so a restart mid-session loses nothing. Requires **Manage Messages** in the channel.

**DM relay (modmail):** any DM sent to the bot is forwarded into a per-user thread under the `adminAlerts` channel (created on first contact, reused after). Any Trusted Few+ member replying inside that thread has their message DM'd back to the agent — the bot double-checks the replier's tier server-side before forwarding, it doesn't rely on the channel already being role-gated. Reacts ✅ on delivered replies, ⚠ if the agent's DMs are closed, ⛔ if a non-Trusted-Few+ member tries to reply in the thread. Images/files travel both ways: attachments on an agent's DM are re-uploaded into the thread, and attachments on an admin's thread reply are re-uploaded back to the agent's DM (a reply can be image-only, with no text). Council Contact (in `/a`) also takes an optional `image`.

Emoji reactions flow through too, in both directions: reacting to either copy of a relayed message (the agent's DM, or its mirror in the thread) mirrors that reaction onto the other copy, and removing it removes the mirrored one. Reactions added from the thread side are only mirrored from Trusted Few+ members (same server-side check as replies). This works for messages sent via Council Contact as well. The mapping between a DM message and its thread copy lives in the `dm_relay_messages` table.

Every admin-only command re-checks the invoker's live Discord roles in code (`src/lib/permissions.js`) before doing anything — it does not rely on Discord's command-permission UI. Optionally, a server admin can *also* restrict who even sees these commands via Server Settings → Integrations, but that's a UI convenience layered on top of the code-level check, not a substitute for it.

## Cyberware

RP-only: no stats, tokens or game effects. **`/m` → Cyberware** (home server only, `src/lib/hubs/menu/cyberware.js`) shows your chrome and the catalog. Chrome is bought through **Tokens → Rewards**, which applies it immediately and posts a note to `adminAlerts`, or applied by an admin. **Server roster** lists everyone's chrome. `/m public:True` posts your loadout. One piece per slot (primary key on `cyberware_installs`), and a total cap that scales with tier: `cyberware.maxInstalls` is the base, `cyberware.maxInstallsByTier` raises it (currently 3, Cognizants 4, Trusted Few 5).

**Cryo Storage, swaps and sales.** Buying chrome for an empty slot asks what happens to the organic part: **Cryo** costs one Tier I token of the buyer's pick (`cryo_fee` in the ledger) and keeps it, or **Discard** is free and that slot must stay chrome forever (`cyberware_installs.cryo` is 1 or 0). Chrome installed before Cryo existed got free Cryo. **Swap** (in `/m` → Cyberware) trades a piece for another in the same slot at full catalog prices: the member pays or gets back the difference (`cyber_swap` / `cyber_swap_refund`), with no Cryo fee. Prices are compared in primaries, so Basic Kiroshi (Yellow) → Sentry (Full Spectrum) costs one Blue. **Sell** pulls chrome from a Cryo slot for its full price (`chrome_sale`) and empties the slot. Discarded slots can only be swapped. Pieces no longer in the catalog have no price, so they can't be swapped or sold; an admin handles those. Swaps and sales post to `adminAlerts`.

**`/a` → Cyberware** (Trusted Few+, `src/lib/hubs/admin/cyberware.js`) — pick a member, view their chrome, apply a catalog piece for free (with free Cryo), or remove a piece (confirms first). Applied chrome still follows the slot and install limits.

The catalog is `cyberware.catalog` in `config.json`: `{ "id": "oracle", "name": "...", "description": "...", "slot": "ocular" }`. Slots are `ocular`, `arms`, `hands`, `nervous`, `head`, `skeleton`, `circulatory`, `skin` and `legs`. Each slot holds at most 25 pieces, and a description can be at most 100 characters. `id` must not contain `:`. Restart the bot after editing it.

## Tokens & Orders

Seven token types per member (`src/lib/tokens.js`): Tier I **Red / Green / Blue**, Tier II **Yellow / Cyan / Magenta**, Tier III **Full Spectrum**. Fusions: Red+Green→Yellow, Green+Blue→Cyan, Red+Blue→Magenta, and Full Spectrum from Red+Green+Blue, Yellow+Blue, Cyan+Red or Magenta+Green (every route costs one of each primary). Every spend is one SQLite transaction with a conditional `amount >= ?` update, so tokens can't be duplicated or go negative however fast buttons are pressed, and every change is written to the append-only `token_ledger`. Tokens can't be traded yet; a trade would be two ledger rows in one transaction.

**`/a` → Tokens** (Trusted Few+, `src/lib/hubs/admin/tokens.js`) — buttons only: pick a member → pick a token → set an amount with `−5 −1 [n] +1 +5` → **Grant** or **Remove** (both disabled at 0). Remove is capped at the member's balance and says so. After each change you're back on the token menu for the same member. Every change is posted to `channels.tokenLog` (admin, member, token, amount, new balance).

**`/a` → Order** (Trusted Few+, `src/lib/hubs/admin/order.js`, engine in `src/lib/orders/`) — one active order at a time (enforced by a unique index, not just the UI). With none active: pick a type — **Vote on a poll** or **React to a message** (paste a message link); **Reply in a thread/channel** or **Post an image** (pick the channel; the bot joins a thread so every message counts); **Join voice for X minutes** (pick the channel, then 5–60 minutes); **Play a game** (pick from `gameTags`, detected from presence); **Check in**; **Recruit someone** (a referral join, paid on top of the referral tokens); or **Manual (done outside Discord)** — then build the reward (any mix of tokens), pick a deadline (none, 1h, 6h, 24h, 3d, 7d), preview, and post to `channels.orders`. While one is active the button reads **Order (active)** and opens a panel to view completers, **End** it, or **Cancel** it (both confirm first). Completion is detected automatically (poll vote, any reaction on the message, any message or image in the channel, cumulative voice minutes counted by a per-minute sweep, presence, check-in, referral). **Manual** orders instead get an **I did it** button on the announcement: the member adds an optional note and the claim lands in `adminAlerts` with Approve/Deny (`src/lib/orders/claims.js`); a claim made while the order was live can still be approved after it closes. Either way, any non-bot member can complete it, is paid at most once per order, and gets a best-effort DM. When an order ends, is cancelled, or passes its deadline, a summary of who completed it is posted and the announcement is marked closed. Cancelling doesn't take back tokens already paid. New order types are one file in `src/lib/orders/types/` plus a line in its `index.js`.

**Rewards** — pressing one opens a preview with its details and cost, and nothing is spent until **Buy** (**Cancel** returns to the list). `rewards` in `config.json`, each `{ "id": "vip", "name": "VIP role", "cost": { "spectrum": 1 }, "grants": { "role": "<role id>" } }` (or `"grants": { "manual": "what an admin hands over" }`, which posts the redemption to `adminAlerts` for someone to fulfil, or `"grants": { "cyberware": "oracle" }`, which installs that catalog piece, or `"grants": { "customRole": true }`, see **Custom Roles**). `id` must not contain `:`. Redeeming spends the tokens first, then grants; if the role can't be given (e.g. the bot's role is below it), the tokens are refunded. The list ships with a Custom role reward plus one reward per cyberware piece, shown 15 to a page. A chrome reward checks the slot and install limit before spending anything.

## Custom Roles

Bought from **`/m` → Tokens → Rewards → Custom role** (`src/lib/customRoles.js`): a modal for the role's name and colour (a swatch or an exact hex), then the bot creates a hoisted role, gives it to you, and keeps it between the `customRoles.dividerRoleId` ("Custom Roles") and `customRoles.floorRoleId` ("Special Roles") dividers. A member can own any number; each one costs +1 of every token in the base cost per role already owned (3, 4, 5… Full Spectrum with the shipped config). **My role(s)** on the Tokens panel edits a role's name/colour for `customRoles.editCost` (1 Full Spectrum by default). If a role was deleted from the server, editing recreates it. Rows live in `custom_roles`.

## Referrals & Divider Roles

`src/lib/referrals.js`. Discord doesn't say which invite a member used, so the bot keeps a snapshot of every invite's use count and, on each join, re-fetches and sees which one went up (joins are processed one at a time). Anything ambiguous is recorded with an unknown inviter and never pays. The inviter earns, as random tokens of that tier:
- **Join:** 2 Tier I tokens (only if the recruit's account is at least 7 days old)
- **Recruit reaches Cognizant:** 2 Tier II tokens
- **Recruit reaches Trusted Few:** 1 Tier III token

Each milestone pays at most once per recruit, a rejoin never pays again, and promotions that happened while the bot was down are paid on startup. The inviter gets a DM and each payout is logged to `channels.tokenLog`. A live **Recruit someone** order or quest pays on top. Stats show on the `/m` Tokens panel. Needs the Guild Invites intent and **Manage Server**.

Every new member is also given each role in `dividerRoles` on join, before the invite lookup, so the member-list category separators are always there.

## Quest Board & Bounties

Engine in `src/lib/quests/quests.js` (sync DB only), board and long-lived `qst:` components in `src/lib/quests/board.js`, bounty posting in `src/lib/quests/bountyFlow.js`.

**The board** is one message in `channels.questBoard`, edited in place whenever anything opens or closes, redrawn on startup, and reposted if someone deletes it. It lists open **quests** grouped by rank and open **bounties**, with a picker (details), **➕ Add to quest list** (a multi-select of everything open to your rank, to take on several at once), **📜 My quest list**, **Post a bounty**, and **My bounties**. Each quest shows how many members are on it and how many are done; the board redraws the moment someone completes one. **`/m` → Quests** (home server only) shows the same thing privately.

**Accept → complete.** Picking a quest or bounty opens its details with buttons for where the member is with it: **➕ Add to quest list** (accept) → (**Complete: submit proof** or, for auto-tracked quests, nothing to press) and **Drop it** → ⏳ proof pending → ✅ completed (or ❌ denied → **Submit proof again**). **My quest list** lists what you've taken on. Accept re-checks the rank against live roles; dropping is only possible before proof is in.

**Quests** (`/a` → Quests, Trusted Few+, `src/lib/hubs/admin/quest.js`) — any number open at once. Title and briefing → **type** → target → rank → reward → **deadline** (the same picker as orders: none, 1h, 6h, 24h, 3d, 7d; `src/lib/deadlines.js`) → preview → post. The types are the `/a` Order types: **Manual** (proof, reviewed by Trusted Few+ in `adminAlerts`) or one that's **auto-tracked** for members who accepted — vote on a poll or react to a message (paste its link), reply or post an image in a channel/thread, spend X minutes in voice, play a game, check in, recruit someone. Auto quests reuse the order matchers unchanged (`src/lib/quests/auto.js`, fed from the same event hooks plus the per-minute sweep). Unlike orders, a quest doesn't create its own poll or thread: link an existing one. The rank sets who can take it (`quests.ranks`). Each member is paid at most once per quest. The panel also cancels a quest or bounty (cancelling a bounty refunds its poster).

**Bounties** — any member can post one (up to `quests.maxOpenBountiesPerMember` open at once): reward first (capped at their balance), then title and description, then a deadline from the same picker (without "No deadline": a bounty holds escrow, so it always ends). Posting takes the reward into **escrow** in the same transaction as the insert, so a bounty can't exist unfunded. Hunters accept it, then submit proof; the claim is DMed to the poster with Approve/Deny (to `adminAlerts` if their DMs are closed, where Council can approve). The first approval pays the hunter from escrow and closes the bounty. Cancelling (My bounties, or an admin) or expiring (per-minute sweep) refunds the poster. Every escrow move is in the same transaction as the status change that causes it, so a bounty can never both pay and refund. Ledger reasons: `quest_reward`, `bounty_escrow`, `bounty_payout`, `bounty_refund`.

## YouTube Uploads

**`/a` → YouTube Uploads** (Council, `src/lib/hubs/admin/uploads.js`, engine in `src/lib/uploads.js`) — add a channel by link, @handle or `UC…` ID, or remove one. Every 10 minutes the bot reads each channel's public RSS feed (no API key) and posts new videos to `channels.announcements`. A video is claimed in `youtube_seen` before it's posted, so it's announced at most once; adding a channel marks its existing videos as seen, and anything older than 48 hours is never posted. Feed errors are logged and retried next tick. TikTok isn't supported: it has no public feed.

## Website (`/a` → Site)

Council only. **New notice** sets the banner at the top of the [message board page](https://remnantactual.github.io/MessageBoard/) and **New announcement** adds a post below it; both show up in a minute or so. **SOTD** adds today's song to the Song of the Day tab from a YouTube link and an optional caption. **New lore** adds an entry to the Lore tab, and **New project** adds one to the Projects tab with a status (active, planned, on hold, done) and an optional due date. Each of those forms can also post to a Discord channel you pick (no pings; later edits don't change the Discord message). **Edit** and **Remove** let you pick an existing post, project, lore entry, or one of the 25 latest songs; a removed post (not a song) has a **Put it back** button. Notices and announcements have a banner color, announcements can also have a look (green camera footage, black and white, a lit candle, a green console, a red alert, a gold sigil, a trial directive, a spectrum token, or a glyph band) and, when edited, a different date, and everything but songs takes Discord formatting; `src/lib/site.js` translates what GitHub doesn't share (underline, small text) and keeps each setting in a hidden comment at the top of the post (`<!-- color: red -->`). Code is in `src/lib/hubs/admin/site.js` and `src/lib/site.js`. Each post is an issue in `RemnantActual/MessageBoard`; removing one closes the issue, so reopening it on GitHub brings the post back. Songs are kept together in one issue per year, titled `Songs 2026` and so on (`src/lib/songs.js`).

**Orders go on the page by themselves.** While an `/a` → Order is active it scrolls in a bar under the page's header, with its reward and deadline, in place of the bar's usual text, and comes down when it ends, is cancelled or expires. `src/lib/orders/siteOrder.js` keeps one issue per active order (`Order: #12`, marked `<!-- order: 12 -->`), checks every minute, and retries if GitHub was down, so don't edit that issue by hand. The page is public: channel mentions become plain channel names there and member mentions become "a member".

To connect it: while signed in to GitHub as `RemnantActual`, make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with access to **only** the MessageBoard repo and one permission, **Issues: Read and write**. Put it in `.env` as `SITE_GITHUB_TOKEN`, then restart the bot. When the token expires, Site says so; make a new one the same way.

## The war (`/war`)

The Outer Heaven war is played on the message board's War tab. Every move is a line of JSON in a comment on the open **War moves** issue in `RemnantActual/MessageBoard`, written by `RemnantActual`; a GitHub Action replays them a few minutes later and saves the war to the site (`data/front-war.json`, and `data/front-moves.json` with the issue's number). The bot only ever adds comments there. Never edit or delete one: the war is replayed from them. Until a war is started there are no files, and the bot posts nothing.

The bot doesn't wait for the Action: `getWar` replays the war itself with the site's own rules. It reads `war/front.js` from the repo through the GitHub API (kept 10 minutes, run in a `vm` context), takes the saved moves in `front-moves.json` up to 15 minutes before it was saved, adds the moves from War moves comments by `RemnantActual` since then (paging through them; `lock`/`unlock` lines and other authors are skipped, as the Action does), and carries on from `front-snap.json`. The result is kept 15 seconds and dropped whenever the bot posts. If any of that fails it uses `front-war.json` and warns once per distinct error.

**`/war`** (`src/commands/war.js`, engine in `src/lib/war.js`) — everything is ephemeral and links to the map. It shows who holds how many nodes, the player pool (less sends still waiting to go out), the major order, the last three lines of the feed and, for an hour, the last send the rules refused ("Last failed deployment"). Anyone can look. **Send troops** (Cognizants+, once every 30 seconds per member) lists the nodes that need troops, most urgent first (or **Type a node**: `G-01`, or `Core Systems`), asks for 1–9999 troops, checks the war is on and the free pool is big enough, and queues `["send", {"node", "n", "by"}]` in `war_outbox`, to go out with the next batch of earnings within a minute; the rules check it all again (a node can only be hit from our lines). The cooldown only starts once a send is queued. **Buy troops** (Cognizants+) spends tokens for troops at the prices in `config.json` `war.troopPrices` (15 a primary, 30 a secondary, 50 a Full Spectrum) and posts `["earn", {"kind": "buy", "n", "by"}]`; the tokens go back if it can't be posted.

**Earnings are automatic**: a check-in that pays its token (so once per window) adds `checkin`, every order completion adds `order` (once per member per order, approved claims included), and messages in the home server are counted per hour and sent once the hour is over as one `chat` move (capped at 500). They wait in `war_outbox` and go out together once a minute, survive a restart or GitHub being down, and are dropped while no war is running or it's paused.

**WAR ALERTs** (`src/lib/warAlerts.js`, every minute) post to `config.json` `war.alertChannel` (empty turns them off): new feed lines of kind alert, loss, win, clash and order, plus our nodes that fall within `war.alertFallHours` (3), together in one red embed (the last 10 lines, and how many more). It has a **Send troops to G-16** button for each node it names that players can send to, and a map link. What's posted is remembered in `war_alerts`, so nothing posts twice; the first poll only remembers what's there, feed lines over 3 hours old are skipped, a failed post is tried again next minute, and a node's fall warning is forgotten once it's safe, so the next threat alerts again. An alert's button (Cognizants+, the same cooldown) shows the node and offers amounts up to `war.alertShare` percent (30) of the free pool, so one alert can't empty it: what it needs, a quarter, half and the max, or **Other amount**. Each press reads the war again; if the pool shrank under the amount, it offers the new amounts instead.

**Sending and buying from the map** (`src/lib/warPass.js`, `src/lib/warMailbox.js`). With `war.mailChannel` set to a channel ID, `/war` gives Cognizants+ an **Open the map signed in** link: the map with a pass in it (who they are, good for 12 hours, signed with a secret the bot makes and keeps in `war_web`). The pass sits after the `#`, so it never reaches a server, and the page takes it out of the address bar. Nothing on the bot's PC is open to the internet: Discord carries the requests. CCN makes a **War map** webhook in that channel and puts its address in the link (never in the page). The page posts each send or buy to the webhook as a message, CCN sees it at once, runs the same code as the buttons (`sendAs`, `buyAs`: roles checked on every request, the 30-second cooldown shared with Discord, sends queued the same way, buys spend their tokens) and edits the message to hold the answer, which the page reads back; a minute later CCN deletes it. Requests older than two minutes (the bot was off) are answered as too late, other messages there are deleted, and each member gets 30 requests a minute. Make the channel private (only CCN needs to see it) and give CCN **Manage Webhooks**, **View Channel** and **Read Message History** there. If the webhook's address gets around, delete the webhook in the channel's settings: CCN makes a new one, and only new links carry it. To sign everyone out, delete the secret: `DELETE FROM war_web`.

To connect it: the same kind of token as the website's (RemnantActual, MessageBoard only, **Issues: Read and write**) in `.env` as `WAR_GITHUB_TOKEN`. Without one it uses `SITE_GITHUB_TOKEN`.

## Data

All state lives in a single SQLite file (`data/ccn.sqlite` by default, gitignored).
Tables: `users`, `checkins`, `meetups`, `missed_checkin_alerts`, `birthday_pings`, `poke_dms`, `dm_threads`, `dm_relay_messages`, `tasks`, `warnings`, `personal_reminders`, `unmatched_game_activities`, `encryption_sessions`, `token_balances`, `token_ledger`, `orders`, `order_completions`, `order_claims`, `order_voice_progress`, `reward_redemptions`, `custom_roles`, `referrals`, `cyberware_installs`, `quests`, `quest_claims`, `quest_voice_progress`, `quest_board`, `youtube_channels`, `youtube_seen`, `ron_runs`, `war_outbox`, `war_chat`, `war_alerts`, `war_web`, and `games` / `game_submissions` / `game_cards` (from the retired Fill in the Blank game).

A task's row is deleted the moment it's marked complete (or its thread is deleted
some other way) — there's no completed-task archive, matching "the thread is
deleted" being the feature's whole model of what "done" means. `warnings`,
`token_ledger` and `unmatched_game_activities` are append-only and never
deleted: a moderation record, the audit trail for every token change, and the
"report each unrecognized game once" memory for `gameAlerts`.

`games`, `game_submissions` and `game_cards` are left over from the retired Fill in
the Blank card game, and `personal_reminders` from the retired `/m` Reminder tool
(its sweep still delivers any reminder already pending). Nothing creates new rows in
them, and nothing drops them.

`casefiles`, `casefile_addenda`, `self_reports`, and `grace_states` still exist in
any database file that already has them, but no command reads or writes any of
them anymore (case files, self-reports/`/report`/`/admin-reports`, and
`/experiment`/`/setgracestate` were all removed) — nothing currently drops those
tables or their data, purely to avoid deleting anything without being asked;
say the word if you'd also like the historical data wiped, not just the commands.

`users.checkin_interval_hours` holds a per-agent override of the check-in window, set via
Checkins → Set interval (in `/a`). `NULL` (the default for every agent) means "use
`ccn.checkInIntervalHours` from `config.json`"; both the missed-checkin sweep and Checkins (in `/a`)
resolve this the same way, via `src/lib/checkins.js`.

Tier/permission checks always read the member's **live Discord roles**, not the
cached `tier` column in `users` — that column is only a convenience record.

## Design notes / things you may want to adjust

- CCN check-in sweeps apply to Cognizants and above — Randoms/Vetting members aren't expected to check in since they haven't been onboarded as agents yet.
- Birthdays post to the `adminAlerts` channel too, pinging Trusted Few and Council at 9 AM Eastern (`src/lib/birthdays.js`). The date comes from the member's submitted intake, so someone without one gets no ping. The message never includes an age or year, since dates of birth are Council-only.
- Missed check-ins post to the `adminAlerts` channel rather than DMing one specific contact, so any Trusted Few+ admin online can respond. Each alert carries a **👉 Poke to check in** button — a one-click alternative to the full `/a` → Checkins → user-select → Poke → modal flow, sending the same reminder DM with no custom note. Whoever clicks it gets the button on that alert disabled and relabeled ("Poked by @admin", or a failure note if the agent's DMs are closed) so a second admin glancing at the channel doesn't also poke the same agent — that only affects this one alert message, not a lasting cooldown, so nothing stops re-poking later (via `/a`) if they still haven't checked in.
- Every successful Checkin (in `/m`) also posts a quick confirmation to `channels.checkins` (or `adminAlerts` if that's unset) (`✅ @agent checked in`), so admins see check-ins as they happen, not just misses.
