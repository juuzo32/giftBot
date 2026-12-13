-- Couple's Telegram Gift-List Bot: Initial Schema (Phase 1 + Phase 2 tables)
-- Dialect: SQLite / Cloudflare D1

CREATE TABLE users (
  user_id      INTEGER PRIMARY KEY,
  username     TEXT,
  display_name TEXT NOT NULL,
  dm_chat_id   INTEGER UNIQUE,
  timezone     TEXT NOT NULL DEFAULT 'Europe/Chisinau',
  prefs_json   TEXT NOT NULL DEFAULT '{}',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE group_settings (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  active_group_id     INTEGER NOT NULL,
  default_currency    TEXT NOT NULL DEFAULT 'MDL' CHECK (length(default_currency) = 3),
  auto_capture_mode   TEXT NOT NULL DEFAULT 'prompt' CHECK (auto_capture_mode IN ('off', 'prompt', 'auto')),
  photo_prompt        INTEGER NOT NULL DEFAULT 1 CHECK (photo_prompt IN (0, 1)),
  partner_labels_json TEXT NOT NULL DEFAULT '{}',
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE tags (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL DEFAULT 'tag' CHECK (kind IN ('tag', 'occasion'))
);

CREATE TABLE gifts (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  visibility             TEXT NOT NULL DEFAULT 'group' CHECK (visibility IN ('group', 'secret')),
  owner_type             TEXT NOT NULL CHECK (owner_type IN ('user', 'shared')),
  owner_user_id          INTEGER REFERENCES users(user_id),
  added_by_user_id       INTEGER NOT NULL REFERENCES users(user_id),
  title                  TEXT NOT NULL,
  notes                  TEXT,
  priority               INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  price_minor            INTEGER CHECK (price_minor IS NULL OR price_minor >= 0),
  currency               TEXT CHECK (currency IS NULL OR length(currency) = 3),
  url                    TEXT,
  normalized_url         TEXT,
  url_meta_status        TEXT NOT NULL DEFAULT 'none' CHECK (url_meta_status IN ('none', 'ok', 'failed')),
  source_chat_id         INTEGER,
  source_message_id      INTEGER,
  media_group_id         TEXT,
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'gifted', 'archived')),
  gifted_by_user_id      INTEGER REFERENCES users(user_id),
  gifted_occasion_tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
  reaction_note          TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now')),
  gifted_at              TEXT,
  CHECK (
    (owner_type = 'user' AND owner_user_id IS NOT NULL) OR
    (owner_type = 'shared' AND owner_user_id IS NULL)
  ),
  CHECK (
    visibility = 'group' OR owner_user_id IS NULL OR owner_user_id != added_by_user_id
  )
);

CREATE TABLE gift_media (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  gift_id        INTEGER NOT NULL REFERENCES gifts(id) ON DELETE CASCADE,
  file_id        TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  media_type     TEXT NOT NULL CHECK (media_type IN ('photo', 'document', 'video')),
  position       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (gift_id, file_unique_id)
);

CREATE TABLE gift_messages (
  chat_id    INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  gift_id    INTEGER NOT NULL REFERENCES gifts(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('source', 'bot_card')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE gift_tags (
  gift_id INTEGER NOT NULL REFERENCES gifts(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (gift_id, tag_id)
);

-- Isolated from `gifts` so group queries never join or leak secret claim state.
CREATE TABLE gift_claims (
  gift_id            INTEGER PRIMARY KEY REFERENCES gifts(id) ON DELETE CASCADE,
  claimed_by_user_id INTEGER NOT NULL REFERENCES users(user_id),
  state              TEXT NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed', 'purchased')),
  secret_note        TEXT,
  claimed_at         TEXT NOT NULL DEFAULT (datetime('now')),
  purchased_at       TEXT
);

CREATE TABLE reminders (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT NOT NULL,
  occasion_tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
  target_user_id  INTEGER REFERENCES users(user_id),
  event_month     INTEGER NOT NULL CHECK (event_month BETWEEN 1 AND 12),
  event_day       INTEGER NOT NULL CHECK (event_day BETWEEN 1 AND 31),
  event_year      INTEGER,
  lead_days_csv   TEXT NOT NULL DEFAULT '30,14,3',
  notify_scope    TEXT NOT NULL DEFAULT 'partner_dm' CHECK (notify_scope IN ('partner_dm', 'group', 'both')),
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE reminder_deliveries (
  reminder_id       INTEGER NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  occurrence_date   TEXT NOT NULL,
  lead_days         INTEGER NOT NULL,
  recipient_chat_id INTEGER NOT NULL,
  sent_at           TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (reminder_id, occurrence_date, lead_days, recipient_chat_id)
);

CREATE TABLE bot_sessions (
  session_key TEXT PRIMARY KEY,
  state_json  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

-- Indexes
CREATE INDEX idx_gifts_browse
  ON gifts(visibility, status, owner_type, owner_user_id, priority ASC, created_at DESC);

CREATE INDEX idx_gifts_price
  ON gifts(status, price_minor);

CREATE INDEX idx_gifts_norm_url
  ON gifts(visibility, normalized_url)
  WHERE normalized_url IS NOT NULL AND status IN ('active', 'gifted');

CREATE UNIQUE INDEX idx_gifts_media_group
  ON gifts(source_chat_id, media_group_id)
  WHERE media_group_id IS NOT NULL;

CREATE INDEX idx_gift_media_gift
  ON gift_media(gift_id, position ASC);

CREATE INDEX idx_gift_messages_g
  ON gift_messages(gift_id);

CREATE INDEX idx_gift_tags_tag
  ON gift_tags(tag_id, gift_id);

CREATE INDEX idx_gift_claims_user
  ON gift_claims(claimed_by_user_id);

CREATE INDEX idx_reminders_date
  ON reminders(is_active, event_month, event_day);
