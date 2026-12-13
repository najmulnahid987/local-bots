import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  parseAllDocuments,
  type ParsedNode
} from 'yaml'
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
import { normalizeFormatExtension } from '../format-detector'
import {
  checkExtractionAbort,
  decodeTextDocumentBytes,
  STRUCTURED_EXTRACTION_LIMITS
} from './text-decoding'

const ALLOWED_STANDARD_YAML_TAGS = new Set([
  'tag:yaml.org,2002:str',
  'tag:yaml.org,2002:int',
  'tag:yaml.org,2002:float',
  'tag:yaml.org,2002:bool',
  'tag:yaml.org,2002:null',
  'tag:yaml.org,2002:map',
  'tag:yaml.org,2002:seq'
])

/**
 * Safe YAML (`.yaml`, `.yml`) AST extractor built on `yaml` v2 with `LineCounter`.
 *
 * Security & Integrity Guarantees:
 * 1. Core schema only (`schema: 'core'`): Custom tags (`!!js/function`, `!custom`, etc.) are rejected cleanly.
 * 2. Alias-bomb protection: Enforces `MAX_YAML_ALIASES` (50) and `MAX_AST_DEPTH` (64).
 * 3. Preserves nested `configPath`, `sectionName`, comments, multi-document boundaries, and source line ranges.
 */
export class YamlExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'yaml-extractor',
    name: 'Safe AST YAML Extractor',
    version: '1.0.0',
    supportedFormats: ['yaml', 'yml'],
    supportedMimeTypes: ['text/yaml', 'application/yaml', 'application/x-yaml'],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    return normalizeFormatExtension(format) === 'yaml'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'YAML', context)
    const lineCounter = new LineCounter()

    let docs: ReturnType<typeof parseAllDocuments>
    try {
      docs = parseAllDocuments(text, {
        lineCounter,
        schema: 'core',
        strict: true,
        uniqueKeys: true,
        keepSourceTokens: false
      })
    } catch (err: unknown) {
      throw DocumentErrors.extractionMalformedInput(
        `Invalid YAML syntax: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    const warnings: DocumentExtractionWarning[] = []
    const blocks: ExtractedDocumentBlock[] = []

    let totalAliases = 0
    let visitedNodes = 0

    const inspectSafety = (node: unknown, depth: number): void => {
      if (depth > STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH) {
        throw DocumentErrors.extractionMalformedInput(
          `YAML nesting depth exceeded safety bound (${STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH}).`
        )
      }
      visitedNodes++
      if (visitedNodes > STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES) {
        throw DocumentErrors.extractionMalformedInput(
          `YAML AST node count exceeded safety bound (${STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES}).`
        )
      }
      if (visitedNodes % 500 === 0) {
        checkExtractionAbort(context)
      }

      if (!node || typeof node !== 'object') return

      if (isAlias(node)) {
        totalAliases++
        if (totalAliases > STRUCTURED_EXTRACTION_LIMITS.MAX_YAML_ALIASES) {
          throw DocumentErrors.extractionMalformedInput(
            `YAML alias expansion limit exceeded (${STRUCTURED_EXTRACTION_LIMITS.MAX_YAML_ALIASES}).`
          )
        }
        return
      }

      const typed = node as { readonly tag?: string }
      if (typed.tag && !ALLOWED_STANDARD_YAML_TAGS.has(typed.tag)) {
        throw DocumentErrors.extractionMalformedInput(
          `YAML security policy violation: unsupported or custom YAML tag '${typed.tag}' is forbidden.`
        )
      }

      if (isMap(node)) {
        for (const pair of node.items) {
          if (isPair(pair)) {
            inspectSafety(pair.key, depth + 1)
            inspectSafety(pair.value, depth + 1)
          }
        }
      } else if (isSeq(node)) {
        for (const item of node.items) {
          inspectSafety(item, depth + 1)
        }
      }
    }

    const getNodeLineRange = (
      node: ParsedNode | null | undefined,
      fallbackLine = 1
    ): {
      readonly lineStart: number
      readonly lineEnd: number
      readonly offsetStart?: number
      readonly offsetEnd?: number
    } => {
      const range = node?.range
      if (!range) {
        return { lineStart: fallbackLine, lineEnd: fallbackLine }
      }
      const startOffset = range[0]
      const endOffset = range[2] ?? range[1]
      const startPos = lineCounter.linePos(startOffset)
      const endPos = lineCounter.linePos(Math.max(startOffset, endOffset - 1))
      return {
        lineStart: startPos.line,
        lineEnd: Math.max(startPos.line, endPos.line),
        offsetStart: startOffset,
        offsetEnd: endOffset
      }
    }

    for (let docIdx = 0; docIdx < docs.length; docIdx++) {
      const ydoc = docs[docIdx]

      for (const err of ydoc.errors) {
        throw DocumentErrors.extractionMalformedInput(`Invalid YAML: ${err.message}`)
      }
      for (const warn of ydoc.warnings) {
        warnings.push({ code: 'YAML_PARSER_WARNING', message: warn.message })
      }

      if (ydoc.contents) {
        inspectSafety(ydoc.contents, 0)
      }

      if (docs.length > 1) {
        const docLoc = getNodeLineRange(ydoc.contents as ParsedNode | null, 1)
        blocks.push({
          type: 'heading',
          text: `YAML Document ${docIdx + 1}`,
          heading: { level: 1, headingPath: [`YAML Document ${docIdx + 1}`] },
          lineStart: docLoc.lineStart,
          lineEnd: docLoc.lineStart,
          location: { lineStart: docLoc.lineStart, lineEnd: docLoc.lineStart }
        })
      }

      const emitEntry = (
        keyName: string | undefined,
        valNode: unknown,
        pathParts: readonly string[],
        topSection: string | undefined,
        leadingComment?: string
      ): void => {
        const parsedNode = valNode as ParsedNode | null | undefined
        const range = getNodeLineRange(parsedNode)
        const configPath = pathParts.join('.')

        if (isMap(valNode) && valNode.items.length > 0 && pathParts.length < 3) {
          if (leadingComment) {
            blocks.push({
              type: 'paragraph',
              text: `# ${leadingComment.trim()}`,
              lineStart: range.lineStart,
              lineEnd: range.lineStart,
              location: {
                lineStart: range.lineStart,
                lineEnd: range.lineStart,
                ...(topSection ? { sectionName: topSection } : {}),
                ...(configPath ? { configPath } : {})
              },
              metadata: {
                isComment: true,
                ...(topSection ? { sectionName: topSection } : {}),
                ...(configPath ? { configPath } : {})
              }
            })
          }

          for (const pair of valNode.items) {
            if (!isPair(pair)) continue
            const kText = isScalar(pair.key) ? String(pair.key.value) : String(pair.key)
            const comment =
              pair.key && typeof (pair.key as ParsedNode).commentBefore === 'string'
                ? ((pair.key as ParsedNode).commentBefore ?? undefined)
                : undefined
            const nextParts = [...pathParts, kText]
            const nextSection = topSection ?? kText
            emitEntry(kText, pair.value, nextParts, nextSection, comment)
          }
          return
        }

        const snippet =
          range.offsetStart !== undefined && range.offsetEnd !== undefined
            ? text.slice(range.offsetStart, range.offsetEnd).trimEnd()
            : parsedNode
              ? String(parsedNode.toString())
              : ''

        const commentPrefix = leadingComment ? `# ${leadingComment.trim()}\n` : ''
        const inlineComment = parsedNode?.comment ? ` # ${parsedNode.comment.trim()}` : ''
        const fullBlockText = keyName
          ? `${commentPrefix}${keyName}: ${snippet}${inlineComment}`.trim()
          : `${commentPrefix}${snippet}${inlineComment}`.trim()

        if (fullBlockText.length > 0) {
          blocks.push({
            type: 'code',
            text: fullBlockText,
            code: { code: fullBlockText, language: 'yaml' },
            lineStart: range.lineStart,
            lineEnd: range.lineEnd,
            location: {
              lineStart: range.lineStart,
              lineEnd: range.lineEnd,
              ...(topSection ? { sectionName: topSection } : {}),
              ...(configPath ? { configPath } : {})
            },
            metadata: {
              ...(topSection ? { sectionName: topSection } : {}),
              ...(configPath ? { configPath } : {}),
              ...(range.offsetStart !== undefined ? { offsetStart: range.offsetStart } : {}),
              ...(range.offsetEnd !== undefined ? { offsetEnd: range.offsetEnd } : {}),
              documentIndex: docIdx + 1
            }
          })
        }
      }

      if (ydoc.commentBefore) {
        blocks.push({
          type: 'paragraph',
          text: ydoc.commentBefore
            .split('\n')
            .map((l) => `# ${l.trim()}`)
            .join('\n'),
          lineStart: 1,
          lineEnd: 1,
          metadata: { isComment: true, documentIndex: docIdx + 1 }
        })
      }

      if (ydoc.contents) {
        emitEntry(undefined, ydoc.contents, [], undefined, undefined)
      }
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent('The YAML file contains no extractable entries.')
    }

    return {
      format: 'yaml',
      text,
      blocks,
      metadata: {
        encoding,
        documentCount: docs.length,
        aliasCount: totalAliases
      },
      warnings,
      quality: {
        fidelity: warnings.length > 0 ? 'medium' : 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: false
      },
      extractor: this.metadata
    }
  }
}
