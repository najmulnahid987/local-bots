import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { runMigrations, getMigrationStatus } from './runner'
import { migrations } from './index'

describe('Migration 016: Add Ollama Local Provider Support', () => {
  let db: Database.Database
  const v15Migrations = migrations.slice(0, 15)
  const v16Migrations = migrations.slice(0, 16)

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
  })

  it('1. preserves all existing cloud provider connections and bot FK links across v15 -> v16 upgrade', () => {
    runMigrations(db, v15Migrations)

    const now = Date.now()
    const kbId = randomUUID()
    db.prepare(
      `
      INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
      VALUES (?, 'Local KB', 'Docs', '/tmp/local-kb', ?, ?)
      `
    ).run(kbId, now, now)

    const cloudProviders = [
      'openai',
      'anthropic',
      'google',
      'groq',
      'xai',
      'openrouter',
      'perplexity'
    ] as const
    const connectionIds: Record<string, string> = {}

    for (const provider of cloudProviders) {
      const id = randomUUID()
      connectionIds[provider] = id
      db.prepare(
        `
        INSERT INTO provider_connections (
          id, provider_id, label, credential_ref, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?)
        `
      ).run(id, provider, `${provider} key`, `cred_${id}`, now, now)
    }

    const botId = randomUUID()
    db.prepare(
      `
      INSERT INTO bots (
        id, knowledge_base_id, provider_connection_id, name, description,
        system_prompt, model_id, status, response_policy, tool_permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'Cloud Bot', 'Desc', 'Sys', 'gpt-6-luna', 'active', 'balanced_kb_first', '[]', ?, ?)
      `
    ).run(botId, kbId, connectionIds.openai, now, now)

    // Verify ollama is rejected prior to Migration 016
    expect(() =>
      db
        .prepare(
          `
          INSERT INTO provider_connections (
            id, provider_id, label, credential_ref, status, created_at, updated_at
          ) VALUES (?, 'ollama', 'Pre-migration Ollama', 'cred_pre_ollama', 'active', ?, ?)
          `
        )
        .run(randomUUID(), now, now)
    ).toThrow()

    runMigrations(db, v16Migrations)

    const rows = db
      .prepare(
        'SELECT id, provider_id, label, auth_mode, credential_ref, endpoint_url, status FROM provider_connections'
      )
      .all() as Array<{
      id: string
      provider_id: string
      label: string
      auth_mode: string
      credential_ref: string | null
      endpoint_url: string | null
      status: string
    }>

    expect(rows).toHaveLength(cloudProviders.length)
    for (const provider of cloudProviders) {
      expect(
        rows.some(
          (r) =>
            r.id === connectionIds[provider] &&
            r.provider_id === provider &&
            r.auth_mode === 'api_key' &&
            r.credential_ref === `cred_${connectionIds[provider]}` &&
            r.endpoint_url === null
        )
      ).toBe(true)
    }

    const bot = db
      .prepare('SELECT id, provider_connection_id FROM bots WHERE id = ?')
      .get(botId) as { id: string; provider_connection_id: string | null }
    expect(bot.provider_connection_id).toBe(connectionIds.openai)

    const status = getMigrationStatus(db, v16Migrations)
    expect(status.currentVersion).toBe(16)
    expect(status.pendingCount).toBe(0)
  })

  it('2. allows credential-free ollama connections while enforcing strict credential constraints on cloud providers', () => {
    runMigrations(db, v16Migrations)

    const now = Date.now()
    const ollamaConn1 = randomUUID()
    const ollamaConn2 = randomUUID()

    db.prepare(
      `
      INSERT INTO provider_connections (
        id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
      ) VALUES (?, 'ollama', 'Local Ollama Default', 'none', NULL, 'http://127.0.0.1:11434', 'active', ?, ?)
      `
    ).run(ollamaConn1, now, now)

    // Multiple credential-free Ollama rows with NULL credential_ref are permitted
    db.prepare(
      `
      INSERT INTO provider_connections (
        id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
      ) VALUES (?, 'ollama', 'Local Ollama Alt Port', 'none', NULL, 'http://localhost:11435', 'active', ?, ?)
      `
    ).run(ollamaConn2, now, now)

    const stored = db
      .prepare(
        'SELECT id, provider_id, auth_mode, credential_ref, endpoint_url FROM provider_connections WHERE id = ?'
      )
      .get(ollamaConn1) as {
      id: string
      provider_id: string
      auth_mode: string
      credential_ref: string | null
      endpoint_url: string | null
    }
    expect(stored).toEqual({
      id: ollamaConn1,
      provider_id: 'ollama',
      auth_mode: 'none',
      credential_ref: null,
      endpoint_url: 'http://127.0.0.1:11434'
    })

    // Cloud provider MUST reject NULL credential_ref and auth_mode='none'
    for (const cloudProvider of [
      'openai',
      'anthropic',
      'google',
      'groq',
      'xai',
      'openrouter',
      'perplexity'
    ]) {
      expect(() =>
        db
          .prepare(
            `
            INSERT INTO provider_connections (
              id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
            ) VALUES (?, ?, 'Bad Cloud Null Cred', 'api_key', NULL, NULL, 'active', ?, ?)
            `
          )
          .run(randomUUID(), cloudProvider, now, now)
      ).toThrow(/CHECK constraint failed/i)

      expect(() =>
        db
          .prepare(
            `
            INSERT INTO provider_connections (
              id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
            ) VALUES (?, ?, 'Bad Cloud None Auth', 'none', NULL, NULL, 'active', ?, ?)
            `
          )
          .run(randomUUID(), cloudProvider, now, now)
      ).toThrow(/CHECK constraint failed/i)

      expect(() =>
        db
          .prepare(
            `
            INSERT INTO provider_connections (
              id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
            ) VALUES (?, ?, 'Bad Cloud Custom Endpoint', 'api_key', ?, 'http://127.0.0.1:11434', 'active', ?, ?)
            `
          )
          .run(randomUUID(), cloudProvider, `cred_${randomUUID()}`, now, now)
      ).toThrow(/CHECK constraint failed/i)
    }

    // Ollama MUST reject fake credential_ref or auth_mode='api_key'
    expect(() =>
      db
        .prepare(
          `
          INSERT INTO provider_connections (
            id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
          ) VALUES (?, 'ollama', 'Fake Ollama Cred', 'none', ?, 'http://127.0.0.1:11434', 'active', ?, ?)
          `
        )
        .run(randomUUID(), `cred_${randomUUID()}`, now, now)
    ).toThrow(/CHECK constraint failed/i)

    expect(() =>
      db
        .prepare(
          `
          INSERT INTO provider_connections (
            id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
          ) VALUES (?, 'ollama', 'Bad Ollama Auth Mode', 'api_key', ?, 'http://127.0.0.1:11434', 'active', ?, ?)
          `
        )
        .run(randomUUID(), `cred_${randomUUID()}`, now, now)
    ).toThrow(/CHECK constraint failed/i)

    // Indexes preserved
    const indexes = db.prepare("PRAGMA index_list('provider_connections')").all() as Array<{
      name: string
    }>
    const indexNames = indexes.map((i) => i.name)
    expect(indexNames).toContain('idx_provider_connections_provider')
    expect(indexNames).toContain('idx_provider_connections_ref')
  })
})
