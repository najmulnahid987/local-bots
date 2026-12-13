import { parse as parseToml, TomlError } from 'smol-toml'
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

interface TomlSectionSlice {
  readonly sectionName: string
  readonly isArrayTable: boolean
  readonly lines: string[]
  readonly lineStart: number
  readonly lineEnd: number
  readonly offsetStart: number
  readonly offsetEnd: number
}

function stripTomlComment(line: string): string {
  let inSingle = false
  let inDouble = false
  let escaped = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (inDouble && ch === '\\') {
      escaped = true
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      continue
    }
    if (!inSingle && !inDouble && ch === '#') {
      return line.slice(0, i)
    }
  }
  return line
}

/**
 * TOML (`.toml`) extractor combining compliant validation via `smol-toml` with
 * line-accurate section, table, array-of-tables, dotted-key, and comment preservation.
 */
export class TomlExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'toml-extractor',
    name: 'TOML Structured Configuration Extractor',
    version: '1.0.0',
    supportedFormats: ['toml'],
    supportedMimeTypes: ['application/toml', 'text/toml'],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'toml'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'TOML', context)

    // Validate compliance (duplicate keys, dotted key conflicts, type/date errors) using smol-toml
    let parsedToml: Record<string, unknown>
    try {
      parsedToml = parseToml(text)
    } catch (err: unknown) {
      if (err instanceof TomlError) {
        throw DocumentErrors.extractionMalformedInput(
          `Invalid TOML at line ${err.line}, column ${err.column}: ${err.message}`
        )
      }
      throw DocumentErrors.extractionMalformedInput(
        `Invalid TOML: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    checkExtractionAbort(context)

    // Partition raw lines by [table] / [[array.of.tables]] while tracking multiline string blocks
    const rawLines = text.split('\n')
    const sections: TomlSectionSlice[] = []
    let currentSectionName = '(root)'
    let currentIsArray = false
    let currentLines: string[] = []
    let currentLineStart = 1
    let currentOffsetStart = 0
    let cursor = 0
    let multilineDelim: '"""' | "'''" | null = null

    const flushSection = (endLine: number, endOffset: number): void => {
      const joined = currentLines.join('\n')
      if (joined.trim().length > 0) {
        sections.push({
          sectionName: currentSectionName,
          isArrayTable: currentIsArray,
          lines: [...currentLines],
          lineStart: currentLineStart,
          lineEnd: endLine,
          offsetStart: currentOffsetStart,
          offsetEnd: endOffset
        })
      }
    }

    for (let idx = 0; idx < rawLines.length; idx++) {
      const lineNum = idx + 1
      const line = rawLines[idx]
      const lineStartOffset = cursor
      const lineEndOffset = cursor + line.length

      if (lineNum % 1000 === 0) {
        checkExtractionAbort(context)
      }

      if (!multilineDelim) {
        const codePart = stripTomlComment(line).trim()
        const arrMatch = codePart.match(/^\[\[(.+)\]\]$/)
        const tblMatch = !arrMatch ? codePart.match(/^\[(.+)\]$/) : null

        if (arrMatch || tblMatch) {
          flushSection(
            Math.max(currentLineStart, lineNum - 1),
            Math.max(currentOffsetStart, lineStartOffset - 1)
          )
          currentSectionName = (arrMatch ? arrMatch[1] : tblMatch![1]).trim()
          currentIsArray = Boolean(arrMatch)
          currentLines = [line]
          currentLineStart = lineNum
          currentOffsetStart = lineStartOffset
        } else {
          if (currentLines.length === 0) {
            currentLineStart = lineNum
            currentOffsetStart = lineStartOffset
          }
          currentLines.push(line)
        }
      } else {
        currentLines.push(line)
      }

      // Track multiline ''' / """ toggle state across lines
      let scanIdx = 0
      while (scanIdx < line.length) {
        if (!multilineDelim) {
          if (line.startsWith('"""', scanIdx)) {
            multilineDelim = '"""'
            scanIdx += 3
            continue
          }
          if (line.startsWith("'''", scanIdx)) {
            multilineDelim = "'''"
            scanIdx += 3
            continue
          }
          scanIdx++
        } else {
          if (line.startsWith(multilineDelim, scanIdx)) {
            multilineDelim = null
            scanIdx += 3
            continue
          }
          scanIdx++
        }
      }

      cursor = lineEndOffset + 1
    }

    flushSection(rawLines.length, text.length)

    const blocks: ExtractedDocumentBlock[] = []
    const warnings: DocumentExtractionWarning[] = []

    for (const sec of sections) {
      const secText = sec.lines.join('\n').trim()
      if (secText.length === 0) continue
      const configPath = sec.sectionName === '(root)' ? 'root' : sec.sectionName

      blocks.push({
        type: 'code',
        text: secText,
        code: { code: secText, language: 'toml' },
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
          tablePath: configPath,
          isArrayTable: sec.isArrayTable,
          offsetStart: sec.offsetStart,
          offsetEnd: sec.offsetEnd
        }
      })
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        'The TOML document contains no configuration data.'
      )
    }

    return {
      format: 'toml',
      text,
      blocks,
      metadata: {
        encoding,
        topLevelKeys: Object.keys(parsedToml),
        sectionCount: blocks.length
      },
      warnings,
      quality: {
        fidelity: 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: false
      },
      extractor: this.metadata
    }
  }
}
