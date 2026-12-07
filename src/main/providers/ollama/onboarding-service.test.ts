import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runMigrations, migrations } from '../../database/migrations'
import { OllamaAdapter } from './ollama-adapter'
import { OnboardingService, ONBOARDING_SETTING_KEYS } from './onboarding-service'
import type { ProviderManagerService } from '../provider-manager/provider-manager-service'

async function startTestOllamaServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string
  ) => void | Promise<void>
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> {
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      void handler(req, res, Buffer.concat(chunks).toString('utf8'))
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
  const addr = srv.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())))
  }
}

function createMemoryMigratedDb(): { db: Database.Database; appliedVersions: number[] } {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const result = runMigrations(db, migrations)
  return { db, appliedVersions: [...result.appliedVersions] }
}

describe('OnboardingService & Local Inference Verification (Phase 14 Step 14.5)', () => {
  const dbs: Database.Database[] = []
  const servers: Array<() => Promise<void>> = []

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()
      if (s) await s()
    }
    while (dbs.length > 0) {
      dbs.pop()?.close()
    }
  })

  it('1–4. distinguishes genuine fresh install from legacy upgrades (with KBs, cloud connections, OR zero KBs)', () => {
    // 1. Fresh install: initial_schema (v1) applied now + empty tables
    const { db: freshDb, appliedVersions: freshApplied } = createMemoryMigratedDb()
    dbs.push(freshDb)
    expect(freshApplied).toContain(1)

    const freshSvc = new OnboardingService({
      db: freshDb,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: freshApplied
    })
    const freshState = freshSvc.getState()
    expect(freshState.onboardingStatus).toBe('not_started')
    expect(freshState.isFreshInstallation).toBe(true)
    expect(freshState.shouldShowOnboardingOnLaunch).toBe(true)

    // 2. Existing user upgrading with 0 Knowledge Bases (v1 was NOT applied in this session!)
    const { db: legacyEmptyDb } = createMemoryMigratedDb()
    dbs.push(legacyEmptyDb)
    const legacyEmptySvc = new OnboardingService({
      db: legacyEmptyDb,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: [] // Prior DB already had schema_migrations v1..v16
    })
    expect(legacyEmptySvc.getState().onboardingStatus).toBe('legacy_existing_user')
    expect(legacyEmptySvc.getState().shouldShowOnboardingOnLaunch).toBe(false)

    // 3. Existing user with KBs even if migrations array wasn't passed cleanly
    const { db: legacyKbDb } = createMemoryMigratedDb()
    dbs.push(legacyKbDb)
    legacyKbDb
      .prepare(
        `INSERT INTO knowledge_bases (id, name, description, storage_path, created_at, updated_at)
         VALUES ('11111111-1111-4111-8111-111111111111', 'Notes', '', 'kb-notes', 1000, 1000)`
      )
      .run()
    const legacyKbSvc = new OnboardingService({
      db: legacyKbDb,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: [1]
    })
    expect(legacyKbSvc.getState().onboardingStatus).toBe('legacy_existing_user')
    expect(legacyKbSvc.getState().shouldShowOnboardingOnLaunch).toBe(false)

    // 4. Existing user with cloud provider connection & other app_settings
    const { db: legacyCloudDb } = createMemoryMigratedDb()
    dbs.push(legacyCloudDb)
    legacyCloudDb
      .prepare(
        `INSERT INTO provider_connections (id, provider_id, label, auth_mode, credential_ref, status, created_at, updated_at)
         VALUES ('conn-1', 'openai', 'Work', 'api_key', 'cred_1', 'active', 1000, 1000)`
      )
      .run()
    const legacyCloudSvc = new OnboardingService({
      db: legacyCloudDb,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: [1]
    })
    expect(legacyCloudSvc.getState().onboardingStatus).toBe('legacy_existing_user')
    expect(legacyCloudSvc.getState().shouldShowOnboardingOnLaunch).toBe(false)
  })

  it('5–8. persists dismissed, incomplete restart resume, completed, and recovers corrupted settings safely', async () => {
    const { db, appliedVersions } = createMemoryMigratedDb()
    dbs.push(db)

    // Dismiss persists across restarts
    const svc1 = new OnboardingService({
      db,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: appliedVersions
    })
    svc1.dismissOnboarding()
    const svc1Reloaded = new OnboardingService({
      db,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: []
    })
    expect(svc1Reloaded.getState().onboardingStatus).toBe('dismissed')
    expect(svc1Reloaded.getState().shouldShowOnboardingOnLaunch).toBe(false)

    // Incomplete setup on fresh install resumes on next restart
    const { db: db2, appliedVersions: av2 } = createMemoryMigratedDb()
    dbs.push(db2)
    const svc2 = new OnboardingService({
      db: db2,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: av2
    })
    svc2.updateState({
      selectedAIPath: 'local',
      selectedLocalModelId: 'qwen3.5:4b',
      lastSetupStep: 'existing_models_found'
    })
    const svc2Restarted = new OnboardingService({
      db: db2,
      adapter: new OllamaAdapter(),
      appliedMigrationVersions: []
    })
    const resumed = svc2Restarted.getState()
    expect(resumed.onboardingStatus).toBe('in_progress')
    expect(resumed.selectedLocalModelId).toBe('qwen3.5:4b')
    expect(resumed.shouldShowOnboardingOnLaunch).toBe(true)

    // Corrupt app_settings status recovers safely
    db2
      .prepare('UPDATE app_settings SET value = ? WHERE key = ?')
      .run('CORRUPT_INVALID', ONBOARDING_SETTING_KEYS.STATUS)
    expect(svc2Restarted.getState().onboardingStatus).toBe('not_started')
  })

  it('9–12. executes bounded local test inference via OllamaAdapter without KB/conversations/cloud fallback, and requires passing test before completing', async () => {
    let chatPayload: Record<string, unknown> | null = null
    let chatMode: 'success' | 'embed_only' | 'error_404' | 'malformed' | 'timeout' = 'success'

    const srv = await startTestOllamaServer(async (req, res, body) => {
      if (req.url === '/api/show') {
        if (chatMode === 'error_404') {
          res.writeHead(404).end(JSON.stringify({ error: "model 'missing:latest' not found" }))
          return
        }
        res.writeHead(200).end(
          JSON.stringify({
            capabilities: chatMode === 'embed_only' ? ['embedding'] : ['completion', 'thinking']
          })
        )
        return
      }
      if (req.url === '/api/chat') {
        chatPayload = JSON.parse(body) as Record<string, unknown>
        if (chatMode === 'malformed') {
          res.writeHead(200).end('{bad json')
          return
        }
        if (chatMode === 'timeout') {
          await new Promise((r) => setTimeout(r, 150))
          res.writeHead(200).end('{}')
          return
        }
        res.writeHead(200).end(
          JSON.stringify({
            model: 'qwen3.5:4b',
            message: { role: 'assistant', content: 'Orbit is ready.' },
            done: true
          })
        )
        return
      }
      res.writeHead(404).end()
    })
    servers.push(srv.close)

    const { db, appliedVersions } = createMemoryMigratedDb()
    dbs.push(db)

    const createConnection = vi.fn().mockResolvedValue({ id: 'conn-ollama-1' })
    const mockProviderMgr = {
      listConnections: vi.fn().mockReturnValue([]),
      createConnection
    } as unknown as ProviderManagerService

    const adapter = new OllamaAdapter({ baseURL: srv.baseUrl })
    const svc = new OnboardingService({
      db,
      adapter,
      providerManager: mockProviderMgr,
      endpointUrl: srv.baseUrl,
      appliedMigrationVersions: appliedVersions
    })

    // Cannot complete BEFORE passing inference test!
    await expect(svc.completeLocalSetup('qwen3.5:4b')).rejects.toThrow(/passed verification/i)

    // Non-chat embedding model rejected
    chatMode = 'embed_only'
    const embedFail = await svc.testLocalModel('nomic-embed-text:latest')
    expect(embedFail.success).toBe(false)
    expect(embedFail.error?.code).toBe('UNSUPPORTED_CAPABILITY')

    // Missing model fails cleanly
    chatMode = 'error_404'
    const missingFail = await svc.testLocalModel('missing:latest')
    expect(missingFail.success).toBe(false)
    expect(missingFail.error?.code).toBe('MODEL_NOT_FOUND')

    // Malformed /api/chat response caught cleanly
    chatMode = 'malformed'
    const malFail = await svc.testLocalModel('qwen3.5:4b')
    expect(malFail.success).toBe(false)

    // Passing test verification passes bounded options & think: false for thinking model, persists zero conversations!
    chatMode = 'success'
    const passRes = await svc.testLocalModel('qwen3.5:4b')
    expect(passRes.success).toBe(true)
    expect(passRes.responseText).toBe('Orbit is ready.')
    expect(chatPayload).toMatchObject({
      model: 'qwen3.5:4b',
      stream: false,
      think: false,
      options: { temperature: 0, num_predict: 32 }
    })

    const convCount = db.prepare('SELECT COUNT(*) AS c FROM conversations').get() as { c: number }
    const msgCount = db.prepare('SELECT COUNT(*) AS c FROM messages').get() as { c: number }
    expect(convCount.c).toBe(0)
    expect(msgCount.c).toBe(0)

    // Completing Local AI persists completed state & creates credential-free Ollama connection without touching Bots
    const completed = await svc.completeLocalSetup('qwen3.5:4b')
    expect(completed.onboardingStatus).toBe('completed')
    expect(completed.selectedAIPath).toBe('local')
    expect(completed.selectedLocalModelId).toBe('qwen3.5:4b')
    expect(completed.shouldShowOnboardingOnLaunch).toBe(false)
    expect(createConnection).toHaveBeenCalledWith({
      providerId: 'ollama',
      label: 'Local AI (Ollama)',
      endpointUrl: srv.baseUrl,
      modelId: 'qwen3.5:4b'
    })

    // Cloud completion path also persists cleanly
    const cloudDone = svc.completeCloudSetup('google')
    expect(cloudDone.selectedAIPath).toBe('cloud')
    expect(cloudDone.selectedCloudProviderId).toBe('google')
  })
})
