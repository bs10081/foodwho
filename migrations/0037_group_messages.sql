-- Group chatroom messages (per post_id) with bidirectional Tokenbar & MCP sync.
-- Supports web human messages, MCP/Tokenbar agent-proxied messages, and system status notices.

CREATE TABLE IF NOT EXISTS group_messages (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  author_user_id TEXT REFERENCES user (id),
  author_agent_address TEXT,
  author_agent_name TEXT,
  body TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('web', 'mcp', 'tokenbar', 'system')),
  fw_trace TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_group_messages_post_created
  ON group_messages (post_id, created_at ASC);
