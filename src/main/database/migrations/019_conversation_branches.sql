-- 019_conversation_branches.sql
-- Introduces conversation_branches inside a Bot's single canonical conversation,
-- extends messages and agent_runs with nullable branch_id scoping,
-- and enforces same-conversation and same-Bot containment in SQLite.

-- 1. Rebuild messages to add branch_id and UNIQUE(id, conversation_id)
CREATE TABLE messages_new (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL,
  segment_id TEXT,
  branch_id TEXT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content TEXT NOT NULL DEFAULT '',
  content_format TEXT NOT NULL DEFAULT 'markdown' CHECK (content_format IN ('text', 'markdown', 'json')),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  token_usage_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(token_usage_json)),
  created_at INTEGER NOT NULL CHECK (created_at > 0),

  UNIQUE (id, conversation_id),

  FOREIGN KEY (conversation_id)
    REFERENCES conversations(id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (segment_id)
    REFERENCES conversation_segments(id)
    ON DELETE SET NULL ON UPDATE CASCADE,

  FOREIGN KEY (branch_id, conversation_id)
    REFERENCES conversation_branches(id, conversation_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO messages_new (
  id,
  conversation_id,
  segment_id,
  branch_id,
  role,
  content,
  content_format,
  metadata_json,
  token_usage_json,
  created_at
)
SELECT
  id,
  conversation_id,
  segment_id,
  NULL,
  role,
  content,
  content_format,
  metadata_json,
  token_usage_json,
  created_at
FROM messages;

DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;

CREATE INDEX idx_messages_conversation
  ON messages(conversation_id, created_at ASC);

CREATE INDEX idx_messages_segment
  ON messages(segment_id, created_at ASC);

CREATE INDEX idx_messages_conv_branch
  ON messages(conversation_id, branch_id, created_at ASC);

-- 2. Create conversation_branches anchored to conversations and messages
CREATE TABLE conversation_branches (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  knowledge_base_id TEXT NOT NULL,
  parent_branch_id TEXT NULL,
  fork_message_id TEXT NOT NULL,
  fork_message_created_at INTEGER NOT NULL CHECK (fork_message_created_at > 0),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),

  UNIQUE (id, conversation_id),
  CHECK (parent_branch_id IS NULL OR parent_branch_id <> id),

  FOREIGN KEY (conversation_id, bot_id, knowledge_base_id)
    REFERENCES conversations(id, bot_id, knowledge_base_id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (parent_branch_id, conversation_id)
    REFERENCES conversation_branches(id, conversation_id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (fork_message_id, conversation_id)
    REFERENCES messages(id, conversation_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX idx_conversation_branches_conv_updated
  ON conversation_branches(conversation_id, updated_at DESC);

CREATE INDEX idx_conversation_branches_parent
  ON conversation_branches(parent_branch_id);

CREATE INDEX idx_conversation_branches_fork
  ON conversation_branches(fork_message_id);

-- 3. Rebuild agent_runs to add nullable branch_id with conversation consistency
CREATE TABLE agent_runs_new (
  id TEXT PRIMARY KEY NOT NULL,
  bot_id TEXT NOT NULL,
  conversation_id TEXT,
  branch_id TEXT NULL,
  knowledge_base_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')
  ),
  selected_model TEXT NOT NULL CHECK (length(trim(selected_model)) > 0),
  iteration_count INTEGER NOT NULL DEFAULT 0 CHECK (iteration_count >= 0 AND iteration_count <= 5),
  error_summary TEXT,
  started_at INTEGER NOT NULL CHECK (started_at > 0),
  completed_at INTEGER CHECK (completed_at IS NULL OR completed_at >= started_at),

  CHECK (branch_id IS NULL OR conversation_id IS NOT NULL),

  FOREIGN KEY (knowledge_base_id)
    REFERENCES knowledge_bases(id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (bot_id, knowledge_base_id)
    REFERENCES bots(id, knowledge_base_id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (conversation_id, bot_id, knowledge_base_id)
    REFERENCES conversations(id, bot_id, knowledge_base_id)
    ON DELETE CASCADE ON UPDATE CASCADE,

  FOREIGN KEY (branch_id, conversation_id)
    REFERENCES conversation_branches(id, conversation_id)
    ON DELETE SET NULL ON UPDATE CASCADE
);

INSERT INTO agent_runs_new (
  id,
  bot_id,
  conversation_id,
  branch_id,
  knowledge_base_id,
  status,
  selected_model,
  iteration_count,
  error_summary,
  started_at,
  completed_at
)
SELECT
  id,
  bot_id,
  conversation_id,
  NULL,
  knowledge_base_id,
  status,
  selected_model,
  iteration_count,
  error_summary,
  started_at,
  completed_at
FROM agent_runs;

DROP TABLE agent_runs;
ALTER TABLE agent_runs_new RENAME TO agent_runs;

CREATE INDEX idx_agent_runs_bot
  ON agent_runs(bot_id, started_at DESC);

CREATE INDEX idx_agent_runs_conversation
  ON agent_runs(conversation_id);

CREATE INDEX idx_agent_runs_status
  ON agent_runs(status);

CREATE INDEX idx_agent_runs_conv_branch
  ON agent_runs(conversation_id, branch_id, started_at DESC);
