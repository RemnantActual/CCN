CREATE TABLE IF NOT EXISTS users (
  discord_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'randoms',
  vetting_checklist TEXT NOT NULL DEFAULT '[]',
  last_checkin_at TEXT,
  checkin_interval_hours INTEGER,
  game_tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- mentally/spiritually/physically/notes are all nullable -- a checkin can be
-- (and by default is) just a bare row with none of them filled in.
CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  mentally TEXT,
  spiritually TEXT,
  physically TEXT,
  notes TEXT,
  checked_in_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meetups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_discord_id TEXT NOT NULL,
  arranged_by_id TEXT NOT NULL,
  code_phrase TEXT NOT NULL,
  contact_description TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- channel_id/message_id point at the alert posted in adminAlerts, so the next
-- alert for the same agent can delete it. Nullable for the same reason as
-- tasks.message_id (insert, then post, then UPDATE) -- and for rows written
-- before these columns existed.
CREATE TABLE IF NOT EXISTS missed_checkin_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  alerted_at TEXT NOT NULL DEFAULT (datetime('now')),
  window_started_at TEXT NOT NULL,
  channel_id TEXT,
  message_id TEXT
);

-- Every poke DM ("Reminder: please check in...") sent to an agent, from any
-- entry point, so the next missed-checkin alert for that agent can delete the
-- stale ones. Rows are hard-deleted along with their messages.
CREATE TABLE IF NOT EXISTS poke_dms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_poke_dms_discord ON poke_dms(discord_id);

CREATE TABLE IF NOT EXISTS dm_threads (
  discord_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Maps each relayed DM-relay message to its counterpart on the other side
-- (the DM the agent sees <-> the copy posted in the admin thread), so a
-- reaction added/removed on one can be mirrored onto the other.
CREATE TABLE IF NOT EXISTS dm_relay_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  dm_message_id TEXT,
  thread_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dm_relay_messages_dm ON dm_relay_messages(dm_message_id);
CREATE INDEX IF NOT EXISTS idx_dm_relay_messages_thread ON dm_relay_messages(thread_message_id);

-- message_id is nullable because it doesn't exist yet at INSERT time -- the
-- summary message posted in the thread needs this row's own id (for its
-- priority/complete buttons), so it's always: insert, then post, then UPDATE
-- message_id. participant_ids follows the same "JSON array in a TEXT column"
-- convention as users.vetting_checklist, rather than a separate join table.
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL UNIQUE,
  message_id TEXT,
  parent_channel_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  participant_ids TEXT NOT NULL DEFAULT '[]',
  priority TEXT NOT NULL DEFAULT 'notice',
  reminder_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_thread ON tasks(thread_id);

-- message_id is the CURRENT round's live status message -- unlike
-- tasks.message_id, it gets replaced with a fresh id every round (not edited
-- forever), so the public thread keeps a scrollable transcript for
-- spectators. player_ids/scores/used_prompts follow the same "JSON array (or
-- object) in a TEXT column" convention as tasks.participant_ids.
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_type TEXT NOT NULL DEFAULT 'blank_fill',
  thread_id TEXT NOT NULL UNIQUE,
  message_id TEXT,
  parent_channel_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'lobby',
  player_ids TEXT NOT NULL DEFAULT '[]',
  scores TEXT NOT NULL DEFAULT '{}',
  round_number INTEGER NOT NULL DEFAULT 0,
  prompt_text TEXT,
  used_prompts TEXT NOT NULL DEFAULT '[]',
  target_score INTEGER NOT NULL DEFAULT 7,
  phase_deadline_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_games_thread ON games(thread_id);
-- Lets the round-timer sweep find due games without a full table scan.
CREATE INDEX IF NOT EXISTS idx_games_sweep ON games(status, phase_deadline_at);

-- votes is a JSON array of voter discord ids, same convention as
-- tasks.participant_ids -- array length is the vote count, and a membership
-- check on it blocks double-voting, no join table needed.
CREATE TABLE IF NOT EXISTS game_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id INTEGER NOT NULL,
  round_number INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  perma_card_id INTEGER,
  votes TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_game_submissions_round ON game_submissions(game_id, round_number);
CREATE UNIQUE INDEX IF NOT EXISTS idx_game_submissions_unique ON game_submissions(game_id, round_number, player_id);

-- The permanent card bank, curated by admins from real submissions.
-- answer_text is copied into game_submissions at pick time and never read
-- live from here again afterward, so editing/deleting a card later can't
-- retroactively change what a past round actually showed.
CREATE TABLE IF NOT EXISTS game_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  answer_text TEXT NOT NULL,
  saved_by_id TEXT NOT NULL,
  source_game_id INTEGER,
  source_player_id TEXT,
  times_used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Lighter-weight moderation record than Demote -- reason is always required,
-- and the "warning #N for this agent" count is derived via COUNT(*) at read
-- time rather than a synced counter column, so there's nothing to keep in sync.
CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_discord_id TEXT NOT NULL,
  issued_by_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_warnings_agent ON warnings(agent_discord_id);

-- A personal self-reminder DM, distinct from tasks.reminder_at (a column on
-- an existing shared entity) -- this isn't tied to anything else, so it gets
-- its own table. One-shot: the sweep DELETEs the row the moment it fires
-- (no entity left behind, no spectator value in keeping a private reminder
-- around afterward -- best-effort delivery, no retry, same as every DM here).
CREATE TABLE IF NOT EXISTS personal_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  note TEXT,
  remind_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_personal_reminders_sweep ON personal_reminders(remind_at);

-- Tracks which unrecognized "Playing X" presence activity names have already
-- been reported to admins (see src/lib/gameTags.js), so an unmatched game
-- only ever generates one gameAlerts post -- not one per presence event,
-- and not one per bot restart (this survives restarts, unlike an in-memory
-- dedupe would). normalized_name is UNIQUE so reporting is a plain
-- insert-if-absent check.
CREATE TABLE IF NOT EXISTS unmatched_game_activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  normalized_name TEXT NOT NULL UNIQUE,
  activity_name TEXT NOT NULL,
  first_seen_id TEXT NOT NULL,
  reported_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The /m Face feature was removed; drop its table (and its indexes with it).
DROP TABLE IF EXISTS faces;

-- Self-reported log of a completed Ready or Not mission run, one row per
-- run -- no verification/approval step, same trust model as checkins.
-- mission_other is only populated when mission = 'other' (the free-text
-- fallback for anything outside the canonical 18 base-game missions).
-- roster is a free-text paragraph, not the JSON-array-of-discord-ids
-- convention used by tasks.participant_ids -- squad members aren't
-- necessarily Discord users, so there's nothing to render as mentions.
-- time_seconds is the normalized (minutes*60+seconds) value so a future
-- /ron leaderboard or history view can ORDER BY it directly instead of
-- parsing a display string.
CREATE TABLE IF NOT EXISTS ron_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  squad TEXT NOT NULL,
  mission TEXT NOT NULL,
  mission_other TEXT,
  grade TEXT NOT NULL,
  time_seconds INTEGER NOT NULL,
  roster TEXT NOT NULL,
  difficulty TEXT NOT NULL DEFAULT 'Normal',
  submitted_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Lets a future "my runs" / history lookup avoid a full table scan, same
-- reasoning as idx_warnings_agent.
CREATE INDEX IF NOT EXISTS idx_ron_runs_submitted_by ON ron_runs(submitted_by_id);

-- One row per channel with an /a "Enable Encryption" window open. Disable
-- re-reads channel history after start_message_id (the bot's own public
-- "encryption enabled" notice), so nothing is captured in memory and a
-- restart mid-session loses nothing.
CREATE TABLE IF NOT EXISTS encryption_sessions (
  channel_id TEXT PRIMARY KEY,
  enabled_by TEXT NOT NULL,
  start_message_id TEXT NOT NULL,
  started_at INTEGER NOT NULL
);

-- Token economy (see src/lib/tokens.js). One row per member per token type;
-- a missing row means 0. The CHECK is a last line of defense -- every spend
-- path already uses a conditional "amount >= ?" UPDATE inside a transaction.
CREATE TABLE IF NOT EXISTS token_balances (
  discord_id TEXT NOT NULL,
  token TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
  PRIMARY KEY (discord_id, token)
);

-- Append-only record of every balance change, written in the same
-- transaction as the change itself. reason is one of admin_grant,
-- admin_remove, order_reward, checkin_reward, fusion, redeem, redeem_refund; ref points at
-- whatever caused it (order id, recipe key, reward id). A future trade is
-- just two rows here in one transaction.
CREATE TABLE IF NOT EXISTS token_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  token TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  reason TEXT NOT NULL,
  actor_id TEXT,
  ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_token_ledger_member ON token_ledger(discord_id);

-- /a Order (see src/lib/orders/). target/reward are JSON in TEXT, same
-- convention as tasks.participant_ids. status: active, ended, cancelled,
-- expired. The partial unique index makes "only one active order" a
-- database rule, so two admins posting at once can't both win.
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  target TEXT NOT NULL,
  reward TEXT NOT NULL,
  deadline_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT NOT NULL,
  announce_channel_id TEXT,
  announce_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  ended_by TEXT,
  -- Faction colours the message board wears while the order is active
  -- (terminids, automatons, illuminate); NULL leaves the board as it is.
  front TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_active ON orders(status) WHERE status = 'active';

-- The primary key is what makes "paid at most once per order" hold: the
-- completion INSERT OR IGNOREs, and the reward is only paid if it inserted.
CREATE TABLE IF NOT EXISTS order_completions (
  order_id INTEGER NOT NULL,
  discord_id TEXT NOT NULL,
  completed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (order_id, discord_id)
);

-- Minutes spent in the target voice channel, credited one minute per sweep
-- tick (cumulative across leaving and rejoining).
CREATE TABLE IF NOT EXISTS order_voice_progress (
  order_id INTEGER NOT NULL,
  discord_id TEXT NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id, discord_id)
);

-- One row per successful reward redemption (refunded attempts are deleted).
CREATE TABLE IF NOT EXISTS reward_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  reward_id TEXT NOT NULL,
  cost TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Personal hoisted roles bought from the token shop (see
-- src/lib/customRoles.js), any number per member. role_id is NULL while
-- creation is in flight. Databases from the one-per-member era (discord_id
-- as the primary key) are rebuilt into this shape by db.js.
CREATE TABLE IF NOT EXISTS custom_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  role_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_edited_at TEXT
);

-- RP-only cyberware (see src/lib/cyberware.js). The primary key is what makes
-- "one piece per slot" a database rule.
CREATE TABLE IF NOT EXISTS cyberware_installs (
  discord_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  item_name TEXT NOT NULL,
  installed_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- 1: the organic part is in Cryo Storage, so the chrome can be sold and the
  -- slot emptied. 0: it was discarded, and the slot must stay chrome.
  cryo INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (discord_id, slot)
);

-- Referral rewards (see src/lib/referrals.js). One row per person ever, so a
-- rejoin keeps the original inviter and never pays twice. inviter_id NULL
-- means the invite couldn't be identified; those rows never pay. Each
-- *_paid_at column is the guard that makes its milestone pay at most once.
CREATE TABLE IF NOT EXISTS referrals (
  invitee_id TEXT PRIMARY KEY,
  inviter_id TEXT,
  invite_code TEXT,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  join_paid_at TEXT,
  cognizant_paid_at TEXT,
  trusted_paid_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_referrals_inviter ON referrals(inviter_id);

-- Manual-order claims (see src/lib/orders/claims.js): a member says they did
-- an out-of-Discord task, an admin approves or denies. One row per member per
-- order; a denied claim can be re-opened as pending by claiming again.
CREATE TABLE IF NOT EXISTS order_claims (
  order_id INTEGER NOT NULL,
  discord_id TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT,
  alert_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (order_id, discord_id)
);

-- Quest board (see src/lib/quests/). kind: 'quest' (admin-made, rank-gated,
-- any number of members can complete it, each paid once) or 'bounty'
-- (member-made, reward held in escrow from the poster, first approved hunter
-- is paid). reward is a JSON token map. status: open, closed, expired,
-- cancelled. winner_id is the hunter a bounty paid. type/target are an order
-- type (src/lib/orders/types) and its JSON target: 'manual' quests and all
-- bounties complete by proof; other types complete automatically for members
-- who accepted.
CREATE TABLE IF NOT EXISTS quests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  rank TEXT,
  type TEXT NOT NULL DEFAULT 'manual',
  target TEXT NOT NULL DEFAULT '{}',
  reward TEXT NOT NULL,
  poster_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  deadline_at TEXT,
  winner_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  closed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_quests_status ON quests(status);

-- One row per member per quest. status: accepted (took it on), pending
-- (proof waiting for review), approved (paid), denied (proof rejected; they
-- can resubmit). The approved transition is what makes "paid at most once"
-- hold for a quest.
CREATE TABLE IF NOT EXISTS quest_claims (
  quest_id INTEGER NOT NULL,
  discord_id TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT,
  alert_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (quest_id, discord_id)
);

-- Minutes an accepted member has spent in a voice quest's channel.
CREATE TABLE IF NOT EXISTS quest_voice_progress (
  quest_id INTEGER NOT NULL,
  discord_id TEXT NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (quest_id, discord_id)
);

-- The one live board message, so it's edited in place rather than reposted.
CREATE TABLE IF NOT EXISTS quest_board (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL
);

-- YouTube upload announcements (see src/lib/uploads.js). Admin-curated
-- channels; youtube_seen is the dedupe: a video is claimed here before it's
-- announced, so it's posted at most once.
CREATE TABLE IF NOT EXISTS youtube_channels (
  channel_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  added_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS youtube_seen (
  video_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Intake form answers (see src/lib/intake.js and intake.json). One 'draft'
-- row per member while they fill it in, so progress survives a dismissed
-- menu; submitting flips it to 'submitted'. The latest submitted row is the
-- current intake, older ones stay as history. source 'google_form' marks rows
-- copied from the old Google Form by scripts/import-intake.js. dob and
-- legal_name are copied out of answers on submit: Council-only fields.
CREATE TABLE IF NOT EXISTS intake_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  source TEXT NOT NULL DEFAULT 'bot',
  answers TEXT NOT NULL DEFAULT '{}',
  legal_name TEXT,
  dob TEXT,
  submitted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_intake_responses_discord ON intake_responses(discord_id);

-- Birthday pings already sent, one per member per year (src/lib/birthdays.js).
CREATE TABLE IF NOT EXISTS birthday_pings (
  discord_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  PRIMARY KEY (discord_id, year)
);

-- The war (src/lib/war.js): earnings waiting to be posted to the War moves
-- issue, one move (JSON) per row, sent together once a minute.
CREATE TABLE IF NOT EXISTS war_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  move TEXT NOT NULL,
  queued_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Chat messages in the home server per UTC hour ("2026-12-18T19"), sent as
-- one chat earning once the hour is over.
CREATE TABLE IF NOT EXISTS war_chat (
  hour TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

-- WAR ALERT news already seen (src/lib/warAlerts.js): feed:<at>:<text>, fall:<node>, and
-- "seeded" once the first poll has remembered what was already there.
CREATE TABLE IF NOT EXISTS war_alerts (key TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')));

-- The war map's sign-in (src/lib/warPass.js): "secret" signs the passes /war hands out.
-- Deleting it signs everyone out.
CREATE TABLE IF NOT EXISTS war_web (k TEXT PRIMARY KEY, v TEXT NOT NULL);
