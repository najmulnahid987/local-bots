import type { Migration } from './types'
import initialSchemaSql from './001_initial_schema.sql?raw'
import providerCredentialRefsSql from './002_provider_credential_refs.sql?raw'
import knowledgeSourcesLifecycleAndFts5Sql from './003_knowledge_sources_lifecycle_and_fts5.sql?raw'
import importRecoveryJournalSql from './004_import_recovery_journal.sql?raw'
import deletionRecoveryJournalSql from './005_deletion_recovery_journal.sql?raw'
import docxPersistenceSupportSql from './006_docx_persistence_support.sql?raw'
import xlsxPersistenceSupportSql from './007_xlsx_persistence_support.sql?raw'
import pptxPersistenceSupportSql from './008_pptx_persistence_support.sql?raw'
import extractedDocumentPersistenceSql from './009_extracted_document_persistence.sql?raw'
import csvPersistenceSupportSql from './010_csv_persistence_support.sql?raw'
import createDocumentValidationSql from './011_create_document_validation.sql?raw'
import singleConversationPerBotSql from './012_single_conversation_per_bot.sql?raw'
import botResponsePoliciesSql from './013_bot_response_policies.sql?raw'
import addGroqProviderSql from './014_add_groq_provider.sql?raw'
import addPerplexityProviderSql from './015_add_perplexity_provider.sql?raw'
import addOllamaLocalProviderSql from './016_add_ollama_local_provider.sql?raw'
import botLineageSql from './017_bot_lineage.sql?raw'
import botFileConnectionsSql from './018_bot_file_connections.sql?raw'
import conversationBranchesSql from './019_conversation_branches.sql?raw'
import priority1DocumentFormatsSql from './020_priority1_document_formats.sql?raw'

export * from './types'
export * from './runner'

/**
 * Production migration registry.
 *
 * Migration 001 establishes the 11 core application relational tables and indexes.
 * Migration 002 evolves provider_connections to store opaque CredentialVault references.
 * Migration 003 evolves knowledge_sources lifecycle statuses and establishes the knowledge_fts FTS5 foundation.
 * Migration 004 establishes the import_recovery_journal table for durable crash resilience.
 * Migration 005 establishes the deletion_recovery_journal table for safe crash recovery during deletions.
 * Migration 006 evolves knowledge_sources.file_type to permit 'docx' persistence.
 * Migration 007 evolves knowledge_sources.file_type to permit 'xlsx' persistence.
 * Migration 008 evolves knowledge_sources.file_type to permit 'pptx' persistence.
 * Migration 009 establishes knowledge_extracted_documents for canonical UniversalDocument persistence.
 * Migration 010 evolves knowledge_sources.file_type to permit 'csv' persistence.
 * Migration 011 establishes knowledge_document_validation for preservation validation persistence.
 * Migration 012 establishes the single conversation per Bot invariant and conversation_segments foundation.
 */
export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: initialSchemaSql
  },
  {
    version: 2,
    name: 'provider_credential_refs',
    sql: providerCredentialRefsSql
  },
  {
    version: 3,
    name: 'knowledge_sources_lifecycle_and_fts5',
    sql: knowledgeSourcesLifecycleAndFts5Sql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 4,
    name: 'import_recovery_journal',
    sql: importRecoveryJournalSql
  },
  {
    version: 5,
    name: 'deletion_recovery_journal',
    sql: deletionRecoveryJournalSql
  },
  {
    version: 6,
    name: 'docx_persistence_support',
    sql: docxPersistenceSupportSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 7,
    name: 'xlsx_persistence_support',
    sql: xlsxPersistenceSupportSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 8,
    name: 'pptx_persistence_support',
    sql: pptxPersistenceSupportSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 9,
    name: 'extracted_document_persistence',
    sql: extractedDocumentPersistenceSql
  },
  {
    version: 10,
    name: 'csv_persistence_support',
    sql: csvPersistenceSupportSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 11,
    name: 'create_document_validation',
    sql: createDocumentValidationSql
  },
  {
    version: 12,
    name: 'single_conversation_per_bot',
    sql: singleConversationPerBotSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 13,
    name: 'bot_response_policies',
    sql: botResponsePoliciesSql
  },
  {
    version: 14,
    name: 'add_groq_provider',
    sql: addGroqProviderSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 15,
    name: 'add_perplexity_provider',
    sql: addPerplexityProviderSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 16,
    name: 'add_ollama_local_provider',
    sql: addOllamaLocalProviderSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 17,
    name: 'bot_lineage',
    sql: botLineageSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 18,
    name: 'bot_file_connections',
    sql: botFileConnectionsSql
  },
  {
    version: 19,
    name: 'conversation_branches',
    sql: conversationBranchesSql,
    disableForeignKeysForTableRebuild: true
  },
  {
    version: 20,
    name: 'priority1_document_formats',
    sql: priority1DocumentFormatsSql,
    disableForeignKeysForTableRebuild: true
  }
]
