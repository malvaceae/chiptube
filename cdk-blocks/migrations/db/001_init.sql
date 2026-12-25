CREATE TABLE users (
  id TEXT PRIMARY KEY,
  oidc_user_id TEXT,
  email TEXT NOT NULL,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX ASYNC idx_users_oidc_user_id ON users (oidc_user_id);
CREATE UNIQUE INDEX ASYNC idx_users_email ON users (email);
CREATE UNIQUE INDEX ASYNC idx_users_username ON users (username);

CREATE TABLE tunes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  midi_file_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  bpm INTEGER NOT NULL DEFAULT 120,
  track_count INTEGER NOT NULL DEFAULT 0,
  note_count INTEGER NOT NULL DEFAULT 0,
  play_count BIGINT NOT NULL DEFAULT 0,
  like_count BIGINT NOT NULL DEFAULT 0,
  comment_count BIGINT NOT NULL DEFAULT 0,
  thumbnail_json TEXT NOT NULL DEFAULT '[]',
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX ASYNC idx_tunes_status_published ON tunes (status, published_at);
CREATE INDEX ASYNC idx_tunes_user_created ON tunes (user_id, created_at);

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  name TEXT NOT NULL
);

CREATE UNIQUE INDEX ASYNC idx_tags_slug ON tags (slug);

CREATE TABLE tune_tags (
  tune_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (tune_id, tag_id)
);

CREATE INDEX ASYNC idx_tune_tags_tag ON tune_tags (tag_id, tune_id);

CREATE TABLE tune_likes (
  tune_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tune_id, user_id)
);

CREATE INDEX ASYNC idx_tune_likes_user ON tune_likes (user_id, created_at);

CREATE TABLE tune_comments (
  id TEXT PRIMARY KEY,
  tune_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX ASYNC idx_tune_comments_tune ON tune_comments (tune_id, created_at);
