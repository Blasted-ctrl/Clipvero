CREATE TABLE IF NOT EXISTS youtube_channels (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  channel_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('own','competitor')),
  handle TEXT,
  title TEXT NOT NULL,
  uploads_playlist TEXT NOT NULL,
  subscribers INTEGER,
  thumbnail_url TEXT,
  added_at INTEGER NOT NULL,
  refreshed_at INTEGER,
  PRIMARY KEY(workspace_id, channel_id)
);
CREATE TABLE IF NOT EXISTS youtube_videos (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  video_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  published_at INTEGER NOT NULL,
  duration_seconds INTEGER,
  thumbnail_url TEXT,
  PRIMARY KEY(workspace_id, video_id),
  FOREIGN KEY(workspace_id, channel_id) REFERENCES youtube_channels(workspace_id, channel_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS youtube_videos_channel ON youtube_videos(workspace_id, channel_id, published_at);
-- Public counts exactly as the YouTube Data API returned them at fetched_at.
CREATE TABLE IF NOT EXISTS youtube_snapshots (
  workspace_id TEXT NOT NULL,
  video_id TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  views INTEGER NOT NULL,
  likes INTEGER,
  comments INTEGER,
  PRIMARY KEY(workspace_id, video_id, fetched_at),
  FOREIGN KEY(workspace_id, video_id) REFERENCES youtube_videos(workspace_id, video_id) ON DELETE CASCADE
);
INSERT OR IGNORE INTO schema_migrations VALUES (5, unixepoch() * 1000);
