CREATE TABLE IF NOT EXISTS youtube_connections (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  channel_id TEXT NOT NULL,
  title TEXT NOT NULL,
  credentials TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  disconnected_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS youtube_connections_workspace ON youtube_connections(workspace_id, disconnected_at);
CREATE TABLE IF NOT EXISTS youtube_uploads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  connection_id TEXT NOT NULL REFERENCES youtube_connections(id),
  source_kind TEXT NOT NULL CHECK(source_kind IN ('render','file')),
  project_id TEXT REFERENCES projects(id),
  revision INTEGER,
  asset_id TEXT REFERENCES assets(id),
  file_name TEXT,
  bytes INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  tags TEXT NOT NULL,
  category_id TEXT NOT NULL,
  privacy TEXT NOT NULL CHECK(privacy IN ('private','unlisted','public')),
  publish_at INTEGER,
  made_for_kids INTEGER NOT NULL CHECK(made_for_kids IN (0,1)),
  thumbnail_asset_id TEXT REFERENCES assets(id),
  state TEXT NOT NULL CHECK(state IN ('queued','uploading','done','failed','uncertain','cancelled')),
  session TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0,
  video_id TEXT,
  error TEXT,
  note TEXT,
  lease_until INTEGER,
  lease_token TEXT,
  next_try INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS youtube_uploads_due ON youtube_uploads(state, next_try);
CREATE INDEX IF NOT EXISTS youtube_uploads_workspace ON youtube_uploads(workspace_id, created_at);
INSERT OR IGNORE INTO schema_migrations VALUES (6, unixepoch() * 1000);
