import { DocumentErrors } from '../../document-errors'
import type {
  IDocumentExtractor,
  ExtractorMetadata,
  DocumentExtractionRequest,
  DocumentExtractionContext,
  DocumentExtractionResult,
  DocumentExtractionWarning,
  ExtractedDocumentBlock
} from '../types'
import { checkExtractionAbort, decodeTextDocumentBytes } from './text-decoding'

interface ParsedIniEntry {
  readonly lineNumber: number
  readonly offsetStart: number
  readonly offsetEnd: number
  readonly rawLine: string
  readonly kind: 'comment' | 'property' | 'malformed'
  readonly key?: string
  readonly value?: string
}

interface ParsedIniSection {
  readonly sectionName: string
  readonly sectionIndex: number
  readonly lineStart: number
  readonly lineEnd: number
  readonly offsetStart: number
  readonly offsetEnd: number
  readonly entries: readonly ParsedIniEntry[]
}

/**
 * Deterministic INI (`.ini`) configuration extractor.
 *
 * Preserves:
 * 1. Named `[section]` blocks (including repeated sections and missing root headers cleanly).
 * 2. Case-sensitive keys, empty values, and `;` / `#` comments.
 * 3. Duplicate keys WITHOUT overwriting earlier values, reporting explicit `DUPLICATE_INI_KEY` warnings.
 * 4. Malformed lines with `MALFORMED_INI_LINE` warnings while preserving original line content and offsets.
 */
export class IniExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'ini-extractor',
    name: 'Section-Aware INI Configuration Extractor',
    version: '1.0.0',
    supportedFormats: ['ini'],
    supportedMimeTypes: ['text/x-ini', 'application/x-ini'],
    isHeavy: false,
    requiresUtilityProcess: false
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'ini'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'INI', context)
    const rawLines = text.split('\n')

    const sections: ParsedIniSection[] = []
    const warnings: DocumentExtractionWarning[] = []
    let duplicateKeyCount = 0
    let malformedLineCount = 0

    let activeSectionName = '(root)'
    let activeSectionOccurrence = 1
    const sectionOccurrenceCounts = new Map<string, number>()
    let activeKeysSeen = new Set<string>()
    let activeEntries: ParsedIniEntry[] = []
    let activeHeaderRawLine: string | undefined
    let activeLineStart = 1
    let activeOffsetStart = 0
    let cursor = 0

    const flushActiveSection = (endLine: number, endOffset: number): void => {
      if (activeEntries.length === 0 && !activeHeaderRawLine) return
      sections.push({
        sectionName: activeSectionName,
        sectionIndex: activeSectionOccurrence,
        lineStart: activeLineStart,
        lineEnd: endLine,
        offsetStart: activeOffsetStart,
        offsetEnd: endOffset,
        entries: [...activeEntries]
      })
      activeEntries = []
      activeHeaderRawLine = undefined
    }

    for (let idx = 0; idx < rawLines.length; idx++) {
      const lineNum = idx + 1
      const rawLine = rawLines[idx]
      const trimmed = rawLine.trim()
      const lineStartOffset = cursor
      const lineEndOffset = cursor + rawLine.length
      cursor = lineEndOffset + 1

      if (lineNum % 1000 === 0) {
        checkExtractionAbort(context)
      }

      if (trimmed.length === 0) {
        continue
      }

      if (trimmed.startsWith(';') || trimmed.startsWith('#')) {
        if (activeEntries.length === 0 && !activeHeaderRawLine) {
          activeLineStart = lineNum
          activeOffsetStart = lineStartOffset
        }
        activeEntries.push({
          lineNumber: lineNum,
          offsetStart: lineStartOffset,
          offsetEnd: lineEndOffset,
          rawLine,
          kind: 'comment'
        })
        continue
      }

      if (trimmed.startsWith('[')) {
        const closeIdx = trimmed.indexOf(']')
        const trailing = closeIdx !== -1 ? trimmed.slice(closeIdx + 1).trim() : ''
        const trailingIsCommentOrEmpty =
          trailing.length === 0 || trailing.startsWith(';') || trailing.startsWith('#')

        if (closeIdx > 1 && trailingIsCommentOrEmpty) {
          flushActiveSection(
            Math.max(activeLineStart, lineNum - 1),
            Math.max(activeOffsetStart, lineStartOffset - 1)
          )
          activeSectionName = trimmed.slice(1, closeIdx).trim()
          const occ = (sectionOccurrenceCounts.get(activeSectionName) ?? 0) + 1
          sectionOccurrenceCounts.set(activeSectionName, occ)
          if (occ > 1) {
            warnings.push({
              code: 'REPEATED_INI_SECTION',
              message: `Repeated INI section '[${activeSectionName}]' at line ${lineNum} (occurrence #${occ}). Preserved without merging away ordering.`
            })
          }
          activeSectionOccurrence = occ
          activeKeysSeen = new Set<string>()
          activeHeaderRawLine = rawLine
          activeLineStart = lineNum
          activeOffsetStart = lineStartOffset
          continue
        }
      }

      const eqIdx = rawLine.indexOf('=')
      if (eqIdx === -1) {
        malformedLineCount++
        warnings.push({
          code: 'MALFORMED_INI_LINE',
          message: `Malformed INI entry without '=' at line ${lineNum}; raw line preserved.`
        })
        if (activeEntries.length === 0 && !activeHeaderRawLine) {
          activeLineStart = lineNum
          activeOffsetStart = lineStartOffset
        }
        activeEntries.push({
          lineNumber: lineNum,
          offsetStart: lineStartOffset,
          offsetEnd: lineEndOffset,
          rawLine,
          kind: 'malformed'
        })
        continue
      }

      const key = rawLine.slice(0, eqIdx).trim()
      const value = rawLine.slice(eqIdx + 1).trim()
      if (key.length === 0) {
        malformedLineCount++
        warnings.push({
          code: 'MALFORMED_INI_LINE',
          message: `Malformed INI entry with empty property name at line ${lineNum}; raw line preserved.`
        })
        if (activeEntries.length === 0 && !activeHeaderRawLine) {
          activeLineStart = lineNum
          activeOffsetStart = lineStartOffset
        }
        activeEntries.push({
          lineNumber: lineNum,
          offsetStart: lineStartOffset,
          offsetEnd: lineEndOffset,
          rawLine,
          kind: 'malformed'
        })
        continue
      }

      if (activeKeysSeen.has(key)) {
        duplicateKeyCount++
        warnings.push({
          code: 'DUPLICATE_INI_KEY',
          message: `Duplicate INI key '${key}' in section '[${activeSectionName}]' at line ${lineNum}. Preserved all occurrences without overwriting.`
        })
      }
      activeKeysSeen.add(key)

      if (activeEntries.length === 0 && !activeHeaderRawLine) {
        activeLineStart = lineNum
        activeOffsetStart = lineStartOffset
      }
      activeEntries.push({
        lineNumber: lineNum,
        offsetStart: lineStartOffset,
        offsetEnd: lineEndOffset,
        rawLine,
        kind: 'property',
        key,
        value
      })
    }

    flushActiveSection(rawLines.length, text.length)

    const blocks: ExtractedDocumentBlock[] = []
    for (const sec of sections) {
      const headerPrefix = sec.sectionName === '(root)' ? '' : `[${sec.sectionName}]\n`
      const bodyText = `${headerPrefix}${sec.entries.map((e) => e.rawLine).join('\n')}`.trim()
      if (bodyText.length === 0) continue

      const configPath = sec.sectionName === '(root)' ? 'root' : sec.sectionName

      blocks.push({
        type: 'code',
        text: bodyText,
        code: { code: bodyText, language: 'ini' },
        lineStart: sec.lineStart,
        lineEnd: sec.lineEnd,
        location: {
          lineStart: sec.lineStart,
          lineEnd: sec.lineEnd,
          sectionName: sec.sectionName,
          configPath
        },
        metadata: {
          sectionName: sec.sectionName,
          configPath,
          sectionOccurrence: sec.sectionIndex,
          propertyCount: sec.entries.filter((e) => e.kind === 'property').length,
          offsetStart: sec.offsetStart,
          offsetEnd: sec.offsetEnd
        }
      })
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent('The INI file contains no extractable entries.')
    }

    return {
      format: 'ini',
      text,
      blocks,
      metadata: {
        encoding,
        sectionCount: blocks.length,
        duplicateKeyCount,
        malformedLineCount
      },
      warnings,
      quality: {
        fidelity: duplicateKeyCount > 0 || malformedLineCount > 0 ? 'medium' : 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: malformedLineCount > 0
      },
      extractor: this.metadata
    }
  }
}
