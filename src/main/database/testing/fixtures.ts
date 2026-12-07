import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  KnowledgeBaseRepository,
  BotRepository,
  KnowledgeBase,
  Bot,
  CreateKnowledgeBaseInput,
  CreateBotInput,
  ToolPermission
} from '../repositories'

let kbCounter = 1
let botCounter = 1
let provCounter = 1

/**
 * Creates a valid Knowledge Base fixture using KnowledgeBaseRepository.
 * Protects immutable system fields from override.
 */
export function createKnowledgeBaseFixture(
  repo: KnowledgeBaseRepository,
  overrides?: Partial<CreateKnowledgeBaseInput>
): KnowledgeBase {
  const name = overrides?.name ?? `Test Knowledge Base ${kbCounter++}`
  const description = overrides?.description ?? 'Test Knowledge Base Fixture'

  return repo.create({
    name,
    description
  })
}

/**
 * Creates a valid Bot fixture using BotRepository.
 * Requires an existing parent Knowledge Base.
 */
export function createBotFixture(
  repo: BotRepository,
  knowledgeBaseId: string,
  overrides?: Partial<Omit<CreateBotInput, 'knowledgeBaseId'>>
): Bot {
  const name = overrides?.name ?? `Test Bot ${botCounter++}`
  const modelId = overrides?.modelId ?? 'gpt-6-luna'
  const description = overrides?.description ?? 'Test Bot Fixture'
  const systemPrompt = overrides?.systemPrompt ?? 'You are a test assistant.'
  const status = overrides?.status ?? 'active'
  const toolPermissions = (overrides?.toolPermissions ?? [
    'search_knowledge_base',
    'read_knowledge_base_document'
  ]) as readonly ToolPermission[]
  const providerConnectionId = overrides?.providerConnectionId ?? null

  return repo.create({
    knowledgeBaseId,
    name,
    modelId,
    description,
    systemPrompt,
    status,
    toolPermissions,
    providerConnectionId
  })
}

export interface ProviderConnectionFixture {
  id: string
  providerName: string
  connectionName: string
  providerId: string
  label: string
  authMode: 'api_key' | 'none'
  credentialRef: string | null
  endpointUrl: string | null
}

/**
 * Inserts a synthetic provider connection record for testing Migration 002/016 schema.
 * Stores opaque credential reference and metadata only; never stores plaintext or raw keys.
 */
export function createProviderConnectionFixture(
  db: Database.Database,
  overrides?: {
    id?: string
    providerName?:
      'openai' | 'anthropic' | 'google' | 'xai' | 'openrouter' | 'groq' | 'perplexity' | 'ollama'
    providerId?:
      'openai' | 'anthropic' | 'google' | 'xai' | 'openrouter' | 'groq' | 'perplexity' | 'ollama'
    connectionName?: string
    label?: string
    credentialRef?: string | null
    endpointUrl?: string | null
    status?: 'active' | 'revoked' | 'error'
  }
): ProviderConnectionFixture {
  const id = overrides?.id ?? randomUUID()
  const providerId = overrides?.providerId ?? overrides?.providerName ?? 'anthropic'
  const isOllama = providerId === 'ollama'
  const authMode = isOllama ? 'none' : 'api_key'
  const label = overrides?.label ?? overrides?.connectionName ?? `Test Provider ${provCounter++}`
  const credentialRef = isOllama ? null : (overrides?.credentialRef ?? `cred_${randomUUID()}`)
  const endpointUrl = isOllama ? (overrides?.endpointUrl ?? 'http://127.0.0.1:11434') : null
  const status = overrides?.status ?? 'active'
  const now = Date.now()

  db.prepare(
    `
    INSERT INTO provider_connections (
      id, provider_id, label, auth_mode, credential_ref, endpoint_url, status, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
  `
  ).run(id, providerId, label, authMode, credentialRef, endpointUrl, status, now, now)

  return {
    id,
    providerName: providerId,
    connectionName: label,
    providerId,
    label,
    authMode,
    credentialRef,
    endpointUrl
  }
}
