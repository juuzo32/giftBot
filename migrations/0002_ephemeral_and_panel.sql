-- Group anti-flood cleanup: active panel tracking & ephemeral message TTL queue
-- Dialect: SQLite / Cloudflare D1

ALTER TABLE group_settings ADD COLUMN active_panel_message_id INTEGER;

CREATE TABLE ephemeral_messages (
  chat_id      INTEGER NOT NULL,
  message_id   INTEGER NOT NULL,
  delete_after TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);

CREATE INDEX idx_ephemeral_delete_after
  ON ephemeral_messages(delete_after);
