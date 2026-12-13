import type {
  PingRequest,
  PingResponse,
  ProviderApi,
  KnowledgeBaseApi,
  KnowledgeDocumentApi,
  BotApi,
  BotFileApi,
  ConversationApi,
  BotMemoryApi,
  DiagnosticsApi,
  DeletionApi,
  PrivacyApi,
  OllamaRuntimeApi,
  OllamaModelManagementApi,
  OllamaOnboardingApi
} from '../shared/ipc'
import type { AgentApi } from './index'

export interface AppApi {
  ping(request: PingRequest): Promise<PingResponse>
  providers: ProviderApi
  knowledgeBases: KnowledgeBaseApi
  knowledgeDocuments?: KnowledgeDocumentApi
  bots?: BotApi
  botFiles?: BotFileApi
  botMemories?: BotMemoryApi
  memories?: BotMemoryApi
  conversation?: ConversationApi
  conversations?: ConversationApi
  agents?: AgentApi
  diagnostics?: DiagnosticsApi
  deletion?: DeletionApi
  privacy?: PrivacyApi
  ollamaRuntime?: OllamaRuntimeApi
  ollamaModels?: OllamaModelManagementApi
  ollamaOnboarding?: OllamaOnboardingApi
}

declare global {
  interface Window {
    api: AppApi
  }
}

export {}
