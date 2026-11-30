import type { ToolPermission } from '../../../../shared/bots'
import { APPROVED_BOT_TOOLS } from '../../../../shared/bots'

export interface BotToolMeta {
  readonly id: ToolPermission
  readonly label: string
  readonly description: string
}

export const BOT_TOOLS_METADATA: readonly BotToolMeta[] = [
  {
    id: 'search_knowledge_base',
    label: 'Search Knowledge Base',
    description: 'Search indexed documents in this Knowledge Base.'
  },
  {
    id: 'read_knowledge_base_document',
    label: 'Read Document',
    description: 'Read full text or sections from a matched document.'
  },
  {
    id: 'prepare_report',
    label: 'Prepare Report',
    description: 'Draft a formatted Markdown report (asks approval before saving).'
  }
]

export function isApprovedTool(tool: string): tool is ToolPermission {
  return (APPROVED_BOT_TOOLS as readonly string[]).includes(tool)
}
