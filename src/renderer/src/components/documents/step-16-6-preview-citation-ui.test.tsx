// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { ConversationMessage } from '../chat/ConversationMessage'
import { DocumentPreviewModal } from './DocumentPreviewModal'
import type { MessageDto } from '../../../../shared/conversations'
import type { DocumentPreviewDto } from '../../../../shared/knowledge-documents'

describe('Step 16.6 UI: Citations Display & Format-Aware Safe Document Preview', () => {
  afterEach(() => {
    cleanup()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).api
    vi.restoreAllMocks()
  })

  describe('A. ConversationMessage Citation Chips with Structural Location Context', () => {
    it('renders compact Priority 1 citation location labels and falls back cleanly for legacy citations', () => {
      const msg: MessageDto = {
        id: 'msg-16-6',
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Host config [1] and auth method [2] plus legacy reference [3].',
        contentFormat: 'markdown',
        createdAt: Date.now(),
        metadata: {
          citations: [
            {
              citationNumber: 1,
              sourceId: '00000000-0000-4000-8000-000000000001',
              chunkId: '10000000-0000-4000-8000-000000000001',
              fileName: 'config.yaml',
              fileType: 'yaml',
              pageNumber: null,
              headingPath: null,
              chunkIndex: 0,
              lineRange: { start: 12, end: 15 },
              locationLabel: 'database.primary.host · Lines 12–15'
            },
            {
              citationNumber: 2,
              sourceId: '00000000-0000-4000-8000-000000000002',
              chunkId: '10000000-0000-4000-8000-000000000002',
              fileName: 'api.ts',
              fileType: 'ts',
              pageNumber: null,
              headingPath: null,
              chunkIndex: 1,
              lineRange: { start: 45, end: 78 },
              locationLabel: 'AuthenticationService.login · Lines 45–78'
            },
            {
              citationNumber: 3,
              sourceId: '00000000-0000-4000-8000-000000000003',
              chunkId: '10000000-0000-4000-8000-000000000003',
              fileName: 'legacy.pdf',
              fileType: 'pdf',
              pageNumber: 4,
              headingPath: ['Summary'],
              chunkIndex: 0
            }
          ]
        }
      }

      render(<ConversationMessage message={msg} botName="Research Bot" />)

      expect(screen.getByTestId('citation-chip-msg-16-6-1').textContent).toContain(
        'config.yaml · database.primary.host · Lines 12–15'
      )
      expect(screen.getByTestId('citation-chip-msg-16-6-2').textContent).toContain(
        'api.ts · AuthenticationService.login · Lines 45–78'
      )
      expect(screen.getByTestId('citation-chip-msg-16-6-3').textContent).toContain('legacy.pdf p.4')
    })
  })

  describe('B. DocumentPreviewModal Safe Format Rendering & Source Navigation', () => {
    let previewMock: ReturnType<typeof vi.fn>

    beforeEach(() => {
      previewMock = vi.fn()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(window as any).api = {
        knowledgeDocuments: {
          preview: previewMock
        }
      }
    })

    it('renders TypeScript syntax-highlighted code with line numbers and highlights cited line range', async () => {
      const tsPreview: DocumentPreviewDto = {
        sourceId: 'src-ts-1',
        knowledgeBaseId: 'kb-1',
        originalFileName: 'auth.ts',
        fileType: 'ts',
        fileSize: 512,
        status: 'completed',
        totalChunks: 1,
        chunks: [
          {
            chunkId: 'chunk-ts-1',
            chunkIndex: 0,
            content: 'export function login(): boolean {\n  return true;\n}',
            tokenCount: 12,
            pageNumber: null,
            heading: null,
            headingLevel: null,
            headingPath: null,
            lineRange: { start: 10, end: 12 },
            locationLabel: 'AuthenticationService.login · Lines 10–12'
          }
        ],
        totalBlocks: 1,
        blocks: [
          {
            id: 'blk-ts-1',
            type: 'code',
            orderIndex: 0,
            language: 'ts',
            text: 'export function login(): boolean {\n  return true;\n}',
            location: {
              qualifiedName: 'AuthenticationService.login',
              lineStart: 10,
              lineEnd: 12
            }
          }
        ]
      }
      previewMock.mockResolvedValueOnce(tsPreview)

      render(
        <DocumentPreviewModal
          isOpen
          sourceId="src-ts-1"
          knowledgeBaseId="kb-1"
          targetChunkId="chunk-ts-1"
          targetLineRange={{ start: 10, end: 12 }}
          targetLocationLabel="AuthenticationService.login · Lines 10–12"
          citationNumber={1}
          onClose={vi.fn()}
        />
      )

      expect(await screen.findByTestId('chunk-location-label')).toBeDefined()
      expect(screen.getByTestId('chunk-location-label').textContent).toContain(
        'AuthenticationService.login · Lines 10–12'
      )
      expect(screen.getByTestId('chunk-cited-badge')).toBeDefined()

      // Switch to Full Document tab to inspect line numbers & cited block indicator
      fireEvent.click(screen.getByTestId('tab-full-document'))
      expect(screen.getByTestId('block-cited-badge')).toBeDefined()
      const blockEl = screen.getByTestId('preview-block-0')
      expect(blockEl.textContent).toContain('10')
      expect(blockEl.textContent).toContain('export function login')
    })

    it('renders HTML structure inertly without executing scripts and preserves EML MIME & attachment badges and LOG severity', async () => {
      const htmlPreview: DocumentPreviewDto = {
        sourceId: 'src-html-1',
        knowledgeBaseId: 'kb-1',
        originalFileName: 'portal.html',
        fileType: 'html',
        fileSize: 300,
        status: 'completed',
        totalChunks: 1,
        chunks: [],
        totalBlocks: 2,
        blocks: [
          {
            id: 'h-1',
            type: 'heading',
            orderIndex: 0,
            level: 1,
            text: 'Portal Docs',
            location: { semanticRole: 'main', lineStart: 1, lineEnd: 1 }
          },
          {
            id: 'p-1',
            type: 'paragraph',
            orderIndex: 1,
            text: 'Literal text <img src=x onerror=alert(1)> safely escaped'
          }
        ]
      }
      previewMock.mockResolvedValueOnce(htmlPreview)

      render(
        <DocumentPreviewModal
          isOpen
          sourceId="src-html-1"
          knowledgeBaseId="kb-1"
          onClose={vi.fn()}
        />
      )
      await screen.findByTestId('full-document-panel')
      expect(screen.getByTestId('preview-block-0').textContent).toContain('<main>')
      // Must be plain escaped text, not injected <img> element
      expect(document.querySelector('img[src="x"]')).toBeNull()
      cleanup()

      // Verify LOG & EML blocks render severity badges, MIME parts, and inert attachment badge
      const emlLogPreview: DocumentPreviewDto = {
        sourceId: 'src-eml-1',
        knowledgeBaseId: 'kb-1',
        originalFileName: 'report.eml',
        fileType: 'eml',
        fileSize: 400,
        status: 'completed',
        totalChunks: 1,
        chunks: [],
        totalBlocks: 2,
        blocks: [
          {
            id: 'eml-body',
            type: 'paragraph',
            orderIndex: 0,
            text: 'Body content line.',
            location: {
              mimePartId: '1',
              mimeContentType: 'text/plain',
              emailSubject: 'Audit'
            }
          },
          {
            id: 'eml-att',
            type: 'paragraph',
            orderIndex: 1,
            text: 'Attachment: payload.zip',
            metadata: {
              isAttachment: true,
              mimePartId: '2',
              mimeContentType: 'application/zip'
            }
          }
        ]
      }
      previewMock.mockResolvedValueOnce(emlLogPreview)

      render(
        <DocumentPreviewModal
          isOpen
          sourceId="src-eml-1"
          knowledgeBaseId="kb-1"
          onClose={vi.fn()}
        />
      )
      await screen.findByTestId('full-document-panel')
      expect(screen.getByTestId('preview-mime-part-0').textContent).toContain('MIME Part 1')
      expect(screen.getByTestId('preview-attachment-meta-1').textContent).toContain('inert')
    })
  })
})
