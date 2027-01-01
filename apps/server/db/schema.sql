-- NET360 Classroom — Cloudflare D1 schema.
-- Applied automatically when the server starts (every statement is idempotent),
-- or by hand: npx wrangler d1 execute <db-name> --remote --file apps/server/db/schema.sql

-- One row per lecture.
CREATE TABLE IF NOT EXISTS class_sessions (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL,
  subject       TEXT NOT NULL,
  topic         TEXT NOT NULL DEFAULT '',
  teacher_uid   TEXT NOT NULL,
  teacher_name  TEXT NOT NULL,
  board_key     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'live',   -- scheduled | live | ended
  started_at    INTEGER NOT NULL,               -- ms epoch
  ended_at      INTEGER,
  last_active   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_live ON class_sessions (status, last_active);
CREATE INDEX IF NOT EXISTS idx_sessions_teacher ON class_sessions (teacher_uid, started_at);

-- Settings chosen when the class starts (expected number of students).
CREATE TABLE IF NOT EXISTS session_settings (
  session_id    TEXT PRIMARY KEY,               -- class_sessions.id (written alongside it)
  size          INTEGER NOT NULL DEFAULT 40
);

-- Whether the host created a meeting or a class (only changes the wording).
CREATE TABLE IF NOT EXISTS session_kind (
  session_id    TEXT PRIMARY KEY,
  kind          TEXT NOT NULL DEFAULT 'class'
);

-- Meetings scheduled for later: when they start and when the link expires.
-- class_sessions.status is 'scheduled' until the host starts it.
CREATE TABLE IF NOT EXISTS session_schedule (
  session_id    TEXT PRIMARY KEY,
  starts_at     INTEGER NOT NULL,               -- ms epoch
  expires_at    INTEGER NOT NULL                -- ms epoch
);
CREATE INDEX IF NOT EXISTS idx_schedule_expiry ON session_schedule (expires_at);

-- Latest board state per lecture. Lets a class survive a server restart and keeps the
-- notes after class. The board itself (gzip JSON) is in R2 at boards/<session_id>.json.gz
-- when R2 is configured (location = 'r2'); otherwise inline here as base64 (location = 'd1').
CREATE TABLE IF NOT EXISTS board_snapshots (
  session_id    TEXT PRIMARY KEY REFERENCES class_sessions (id),
  seq           INTEGER NOT NULL,
  pages         INTEGER NOT NULL,
  strokes       INTEGER NOT NULL,
  location      TEXT NOT NULL DEFAULT 'd1',
  bytes         INTEGER NOT NULL DEFAULT 0,
  data          TEXT NOT NULL DEFAULT '',
  updated_at    INTEGER NOT NULL
);

-- Attendance: who joined each lecture and when they were last seen.
CREATE TABLE IF NOT EXISTS session_participants (
  session_id    TEXT NOT NULL REFERENCES class_sessions (id),
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL,                  -- teacher | student
  joined_at     INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL,
  PRIMARY KEY (session_id, user_id)
);

-- Participation: every raised hand.
CREATE TABLE IF NOT EXISTS hand_raises (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT NOT NULL REFERENCES class_sessions (id),
  user_id       TEXT NOT NULL,
  raised_at     INTEGER NOT NULL,
  lowered_at    INTEGER,
  lowered_by    TEXT                            -- student | teacher
);
CREATE INDEX IF NOT EXISTS idx_hands_session ON hand_raises (session_id, user_id);

-- Private messages between the teacher and individual students.
CREATE TABLE IF NOT EXISTS chat_messages (
  id            TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL REFERENCES class_sessions (id),
  from_uid      TEXT NOT NULL,
  from_name     TEXT NOT NULL,
  to_uid        TEXT NOT NULL,
  text          TEXT NOT NULL,
  at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages (session_id, at);

-- Limits a session runs under (the host's plan, or the free class). NULL = no limit.
CREATE TABLE IF NOT EXISTS session_limits (
  session_id    TEXT PRIMARY KEY,
  max_people    INTEGER,
  max_minutes   INTEGER
);

-- What each host has paid for: a copy of RevenueCat's record, keyed by account ID.
CREATE TABLE IF NOT EXISTS host_plans (
  uid           TEXT PRIMARY KEY,
  plan          TEXT,                           -- starter | pro | campus | NULL
  expires_at    INTEGER NOT NULL DEFAULT 0,     -- ms epoch
  renews        INTEGER NOT NULL DEFAULT 0,
  checked_at    INTEGER NOT NULL
);

-- Who has used their one free class (a one-way hash of the email address).
CREATE TABLE IF NOT EXISTS free_classes (
  host_key      TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL,
  used_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_free_session ON free_classes (session_id);

-- People the host removed from a meeting, so a server restart doesn't let them back in.
-- Erased with the meeting.
CREATE TABLE IF NOT EXISTS session_removed (
  session_id    TEXT NOT NULL,
  uid           TEXT NOT NULL,
  name          TEXT NOT NULL,
  PRIMARY KEY (session_id, uid)
);

-- Reports people make about a person, a message or shared content. Kept for 90 days
-- so they can be looked into, then erased.
CREATE TABLE IF NOT EXISTS reports (
  id            TEXT PRIMARY KEY,
  at            INTEGER NOT NULL,
  session_id    TEXT NOT NULL,
  code          TEXT NOT NULL,
  host_uid      TEXT NOT NULL,
  from_uid      TEXT NOT NULL,
  from_name     TEXT NOT NULL,
  about_uid     TEXT,                           -- NULL = what was being shown
  about_name    TEXT NOT NULL,
  reason        TEXT NOT NULL,
  note          TEXT NOT NULL DEFAULT '',
  message       TEXT,                           -- the reported message, if it was one
  status        TEXT NOT NULL DEFAULT 'open',   -- open | done
  outcome       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status, at);
