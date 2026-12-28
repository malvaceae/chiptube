ALTER TABLE users ADD COLUMN deleting_at TIMESTAMPTZ;
ALTER TABLE tune_tags ADD COLUMN display_name TEXT;
ALTER TABLE tune_tags ADD COLUMN position INTEGER;

CREATE TABLE tune_uploads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  tune_id TEXT,
  fields_hash TEXT
);

CREATE INDEX ASYNC idx_uploads_owner ON tune_uploads (user_id, id);
CREATE INDEX ASYNC idx_uploads_tune ON tune_uploads (tune_id);
CREATE INDEX ASYNC idx_uploads_expiration ON tune_uploads (expires_at);

CREATE TABLE file_cleanup (
  file_key TEXT PRIMARY KEY,
  due_at TIMESTAMPTZ NOT NULL,
  collecting BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX ASYNC idx_file_cleanup_due ON file_cleanup (due_at);
