ALTER TABLE users ADD COLUMN account_key TEXT;
ALTER TABLE users ADD COLUMN legacy_email_verified BOOLEAN;
ALTER TABLE users ADD COLUMN legacy_google_sub TEXT;

CREATE TABLE user_handles (
  username TEXT PRIMARY KEY,
  user_id TEXT NOT NULL
);
CREATE INDEX ASYNC idx_handles_owner ON user_handles (user_id);
