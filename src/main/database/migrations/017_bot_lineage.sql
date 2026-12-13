-- Migration 017: Bot Branching & Lineage (Phase 15.2)
-- Evolves bots to store optional parent-child lineage metadata:
--   1. parent_bot_id (nullable, references bots(id, knowledge_base_id) ON DELETE RESTRICT)
--   2. parent_bot_name_snapshot (nullable, preserves historical parent name after parent deletion)
--   3. branched_at (nullable, timestamp when child Bot was branched from parent)
--
-- Invariants enforced:
-- - Non-branched and existing Bots have all three fields set to NULL.
-- - Same-Knowledge-Base lineage enforced via composite FK (parent_bot_id, knowledge_base_id).
-- - Self-parenting blocked via CHECK (parent_bot_id IS NULL OR parent_bot_id <> id).
-- - Lineage consistency enforced via CHECK:
--   * When parent_bot_id IS NOT NULL, both parent_bot_name_snapshot and branched_at must be present.
--   * parent_bot_name_snapshot and branched_at are always either both NULL or both non-NULL
--     (preserving historical origin if parent_bot_id is detached to NULL upon parent deletion).
-- - Rebuilds bots using the standard SQLite table rebuild pattern
--   (migration runner handles PRAGMA foreign_keys = OFF via disableForeignKeysForTableRebuild).
-- - Preserves all existing Bot rows, columns, constraints, FKs, and indexes.

CREATE TABLE bots_new (
    id TEXT PRIMARY KEY NOT NULL,
    knowledge_base_id TEXT NOT NULL,
    provider_connection_id TEXT,
    parent_bot_id TEXT,
    parent_bot_name_snapshot TEXT CHECK (
        parent_bot_name_snapshot IS NULL OR length(trim(parent_bot_name_snapshot)) > 0
    ),
    branched_at INTEGER CHECK (branched_at IS NULL OR branched_at > 0),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    description TEXT NOT NULL DEFAULT '',
    system_prompt TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL CHECK (length(trim(model_id)) > 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    response_policy TEXT NOT NULL DEFAULT 'balanced_kb_first' CHECK (
        response_policy IN ('strict_kb_only', 'balanced_kb_first', 'general_ai_chat')
    ),
    tool_permissions_json TEXT NOT NULL DEFAULT '[]' CHECK (
        CASE
            WHEN json_valid(tool_permissions_json) THEN json_type(tool_permissions_json) = 'array'
            ELSE 0
        END
    ),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    UNIQUE (id, knowledge_base_id),
    CHECK (parent_bot_id IS NULL OR parent_bot_id <> id),
    CHECK (
        (parent_bot_id IS NULL OR (branched_at IS NOT NULL AND parent_bot_name_snapshot IS NOT NULL))
        AND ((branched_at IS NULL) = (parent_bot_name_snapshot IS NULL))
    ),
    FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY (provider_connection_id) REFERENCES provider_connections(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    FOREIGN KEY (parent_bot_id, knowledge_base_id) REFERENCES bots(id, knowledge_base_id) ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO bots_new (
    id,
    knowledge_base_id,
    provider_connection_id,
    parent_bot_id,
    parent_bot_name_snapshot,
    branched_at,
    name,
    description,
    system_prompt,
    model_id,
    status,
    response_policy,
    tool_permissions_json,
    created_at,
    updated_at
)
SELECT
    id,
    knowledge_base_id,
    provider_connection_id,
    NULL,
    NULL,
    NULL,
    name,
    description,
    system_prompt,
    model_id,
    status,
    response_policy,
    tool_permissions_json,
    created_at,
    updated_at
FROM bots;

DROP TABLE bots;

ALTER TABLE bots_new RENAME TO bots;

-- Recreate authoritative indexes preserved from Migration 001 and add lineage indexes
CREATE INDEX idx_bots_kb ON bots(knowledge_base_id);
CREATE INDEX idx_bots_provider ON bots(provider_connection_id);
CREATE INDEX idx_bots_parent ON bots(parent_bot_id);
CREATE INDEX idx_bots_kb_parent ON bots(knowledge_base_id, parent_bot_id);
