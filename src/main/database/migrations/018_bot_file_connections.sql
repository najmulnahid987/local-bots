-- 018_bot_file_connections.sql
-- Adds Bot file_access_mode configuration and explicit Bot-File connections
-- within the same parent Knowledge Base while preserving document originals.

ALTER TABLE bots
  ADD COLUMN file_access_mode TEXT NOT NULL DEFAULT 'all_kb_documents'
  CHECK (file_access_mode IN ('all_kb_documents', 'selected_documents'));

CREATE TABLE bot_file_connections (
  id TEXT PRIMARY KEY NOT NULL,
  bot_id TEXT NOT NULL,
  knowledge_base_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  connection_role TEXT NOT NULL DEFAULT 'standard'
    CHECK (connection_role IN ('standard', 'prioritized')),
  created_at INTEGER NOT NULL CHECK (created_at > 0),

  UNIQUE (bot_id, source_id),

  FOREIGN KEY (knowledge_base_id)
    REFERENCES knowledge_bases(id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (bot_id, knowledge_base_id)
    REFERENCES bots(id, knowledge_base_id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (source_id, knowledge_base_id)
    REFERENCES knowledge_sources(id, knowledge_base_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX idx_bot_file_conn_bot
  ON bot_file_connections(bot_id);

CREATE INDEX idx_bot_file_conn_source
  ON bot_file_connections(source_id);

CREATE INDEX idx_bot_file_conn_kb
  ON bot_file_connections(knowledge_base_id);
