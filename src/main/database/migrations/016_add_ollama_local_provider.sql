-- Migration 016: Add Ollama Local Provider & Credential-Free Connection Support
-- Evolves provider_connections to:
-- 1. Permit 'ollama' alongside the seven cloud AI providers.
-- 2. Introduce explicit auth_mode ('api_key' | 'none') and optional endpoint_url.
-- 3. Allow credential_ref to be NULL exclusively for credential-free local 'ollama' connections
--    while continuing to require valid non-empty credential_ref for all cloud providers.
--
-- Note: Rebuilds provider_connections using the standard SQLite table rebuild pattern
-- (migration runner handles PRAGMA foreign_keys = OFF via disableForeignKeysForTableRebuild).
-- Preserves all existing provider connections, bots.provider_connection_id FK references, and indexes.

CREATE TABLE provider_connections_new (
    id TEXT PRIMARY KEY NOT NULL,
    provider_id TEXT NOT NULL CHECK (provider_id IN ('openai', 'anthropic', 'google', 'groq', 'xai', 'openrouter', 'perplexity', 'ollama')),
    label TEXT NOT NULL CHECK (length(trim(label)) > 0),
    auth_mode TEXT NOT NULL DEFAULT 'api_key' CHECK (auth_mode IN ('api_key', 'none')),
    credential_ref TEXT UNIQUE CHECK (credential_ref IS NULL OR length(trim(credential_ref)) > 0),
    endpoint_url TEXT CHECK (endpoint_url IS NULL OR length(trim(endpoint_url)) > 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'error')),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    CHECK (
        (
            provider_id = 'ollama'
            AND auth_mode = 'none'
            AND credential_ref IS NULL
        )
        OR
        (
            provider_id <> 'ollama'
            AND auth_mode = 'api_key'
            AND credential_ref IS NOT NULL
            AND length(trim(credential_ref)) > 0
            AND endpoint_url IS NULL
        )
    )
);

INSERT INTO provider_connections_new (
    id,
    provider_id,
    label,
    auth_mode,
    credential_ref,
    endpoint_url,
    status,
    created_at,
    updated_at
)
SELECT
    id,
    provider_id,
    label,
    'api_key',
    credential_ref,
    NULL,
    status,
    created_at,
    updated_at
FROM provider_connections;

DROP TABLE provider_connections;

ALTER TABLE provider_connections_new RENAME TO provider_connections;

-- Recreate authoritative indexes preserved from Migration 001 / 014 / 015
CREATE INDEX IF NOT EXISTS idx_provider_connections_provider ON provider_connections(provider_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_connections_ref ON provider_connections(credential_ref);
