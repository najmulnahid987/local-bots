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
import {
  checkExtractionAbort,
  decodeTextDocumentBytes,
  LineOffsetIndex,
  STRUCTURED_EXTRACTION_LIMITS
} from '../structured/text-decoding'

export type JsonAstValue =
  | {
      readonly kind: 'object'
      readonly entries: readonly JsonAstObjectEntry[]
      readonly startOffset: number
      readonly endOffset: number
      readonly duplicateKeys: readonly string[]
    }
  | {
      readonly kind: 'array'
      readonly elements: readonly JsonAstValue[]
      readonly startOffset: number
      readonly endOffset: number
    }
  | {
      readonly kind: 'string' | 'number' | 'boolean' | 'null'
      readonly value: string | number | boolean | null
      readonly raw: string
      readonly startOffset: number
      readonly endOffset: number
    }

export interface JsonAstObjectEntry {
  readonly key: string
  readonly value: JsonAstValue
  readonly startOffset: number
  readonly endOffset: number
  readonly isDuplicateKey: boolean
}

export interface ParsedJsonAstResult {
  readonly root: JsonAstValue
  readonly duplicatePaths: readonly string[]
  readonly nodeCount: number
}

/**
 * Strict, non-evaluating RFC 8259 JSON parser retaining exact UTF-16 character spans
 * for every value node and detecting duplicate object keys without silently overwriting them.
 */
export function parseJsonAst(
  input: string,
  options?: {
    readonly maxDepth?: number
    readonly maxNodes?: number
    readonly context?: DocumentExtractionContext
  }
): ParsedJsonAstResult {
  const maxDepth = options?.maxDepth ?? STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH
  const maxNodes = options?.maxNodes ?? STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES
  const duplicatePaths: string[] = []
  let pos = 0
  let nodeCount = 0
  const len = input.length

  const skipWs = (): void => {
    while (pos < len) {
      const ch = input.charCodeAt(pos)
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        pos++
      } else {
        break
      }
    }
  }

  const readStringToken = (): {
    readonly value: string
    readonly start: number
    readonly end: number
  } => {
    const start = pos
    if (input.charCodeAt(pos) !== 34) {
      throw new Error(`Expected '"' at offset ${pos}`)
    }
    pos++
    let out = ''
    while (pos < len) {
      const ch = input.charCodeAt(pos)
      if (ch === 34) {
        pos++
        return { value: out, start, end: pos }
      }
      if (ch < 0x20) {
        throw new Error(`Unescaped control character in JSON string at offset ${pos}`)
      }
      if (ch === 92) {
        pos++
        if (pos >= len) throw new Error('Unterminated JSON escape sequence')
        const esc = input[pos++]
        switch (esc) {
          case '"':
          case '\\':
          case '/':
            out += esc
            break
          case 'b':
            out += '\b'
            break
          case 'f':
            out += '\f'
            break
          case 'n':
            out += '\n'
            break
          case 'r':
            out += '\r'
            break
          case 't':
            out += '\t'
            break
          case 'u': {
            const hex = input.slice(pos, pos + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new Error(`Invalid unicode escape \\u${hex} at offset ${pos}`)
            }
            out += String.fromCharCode(parseInt(hex, 16))
            pos += 4
            break
          }
          default:
            throw new Error(`Invalid JSON escape '\\${esc}' at offset ${pos - 1}`)
        }
      } else {
        out += input[pos++]
      }
    }
    throw new Error(`Unterminated JSON string starting at offset ${start}`)
  }

  const parseValue = (depth: number, path: string): JsonAstValue => {
    if (depth > maxDepth) {
      throw new Error(`JSON nesting depth exceeded maximum limit (${maxDepth}) at ${path}`)
    }
    nodeCount++
    if (nodeCount > maxNodes) {
      throw new Error(`JSON node count exceeded maximum limit (${maxNodes}) at ${path}`)
    }
    if (nodeCount % 1000 === 0) {
      checkExtractionAbort(options?.context)
    }

    skipWs()
    if (pos >= len) {
      throw new Error(`Unexpected end of JSON input at offset ${pos}`)
    }

    const ch = input[pos]
    if (ch === '{') {
      const start = pos++
      skipWs()
      const entries: JsonAstObjectEntry[] = []
      const seenKeys = new Map<string, number>()
      const duplicateKeys: string[] = []

      if (pos < len && input[pos] === '}') {
        pos++
        return { kind: 'object', entries, startOffset: start, endOffset: pos, duplicateKeys }
      }

      while (pos < len) {
        skipWs()
        const keyToken = readStringToken()
        skipWs()
        if (input[pos] !== ':') {
          throw new Error(`Expected ':' after object key "${keyToken.value}" at offset ${pos}`)
        }
        pos++
        const count = (seenKeys.get(keyToken.value) ?? 0) + 1
        seenKeys.set(keyToken.value, count)
        const isDuplicateKey = count > 1
        const entryPath = `${path}.${keyToken.value}`
        if (isDuplicateKey) {
          duplicateKeys.push(keyToken.value)
          duplicatePaths.push(`${entryPath}#dup${count}`)
        }
        const val = parseValue(depth + 1, isDuplicateKey ? `${entryPath}[dup#${count}]` : entryPath)
        entries.push({
          key: keyToken.value,
          value: val,
          startOffset: keyToken.start,
          endOffset: val.endOffset,
          isDuplicateKey
        })
        skipWs()
        if (input[pos] === ',') {
          pos++
          continue
        }
        if (input[pos] === '}') {
          pos++
          return { kind: 'object', entries, startOffset: start, endOffset: pos, duplicateKeys }
        }
        throw new Error(`Expected ',' or '}' in JSON object at offset ${pos}`)
      }
      throw new Error(`Unterminated JSON object starting at offset ${start}`)
    }

    if (ch === '[') {
      const start = pos++
      skipWs()
      const elements: JsonAstValue[] = []

      if (pos < len && input[pos] === ']') {
        pos++
        return { kind: 'array', elements, startOffset: start, endOffset: pos }
      }

      while (pos < len) {
        const elIdx = elements.length
        elements.push(parseValue(depth + 1, `${path}[${elIdx}]`))
        skipWs()
        if (input[pos] === ',') {
          pos++
          continue
        }
        if (input[pos] === ']') {
          pos++
          return { kind: 'array', elements, startOffset: start, endOffset: pos }
        }
        throw new Error(`Expected ',' or ']' in JSON array at offset ${pos}`)
      }
      throw new Error(`Unterminated JSON array starting at offset ${start}`)
    }

    if (ch === '"') {
      const strTok = readStringToken()
      return {
        kind: 'string',
        value: strTok.value,
        raw: input.slice(strTok.start, strTok.end),
        startOffset: strTok.start,
        endOffset: strTok.end
      }
    }

    if (input.startsWith('true', pos)) {
      const start = pos
      pos += 4
      return { kind: 'boolean', value: true, raw: 'true', startOffset: start, endOffset: pos }
    }
    if (input.startsWith('false', pos)) {
      const start = pos
      pos += 5
      return { kind: 'boolean', value: false, raw: 'false', startOffset: start, endOffset: pos }
    }
    if (input.startsWith('null', pos)) {
      const start = pos
      pos += 4
      return { kind: 'null', value: null, raw: 'null', startOffset: start, endOffset: pos }
    }

    const numMatch = input.slice(pos).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)
    if (numMatch) {
      const raw = numMatch[0]
      const start = pos
      pos += raw.length
      return {
        kind: 'number',
        value: Number(raw),
        raw,
        startOffset: start,
        endOffset: pos
      }
    }

    throw new Error(`Unexpected token '${ch}' in JSON at offset ${pos}`)
  }

  skipWs()
  const root = parseValue(0, '$')
  skipWs()
  if (pos < len) {
    throw new Error(`Unexpected trailing JSON content at offset ${pos}`)
  }

  return { root, duplicatePaths, nodeCount }
}

function isPrimitiveAst(node: JsonAstValue): boolean {
  return (
    node.kind === 'string' ||
    node.kind === 'number' ||
    node.kind === 'boolean' ||
    node.kind === 'null'
  )
}

function stringifyPrimitive(node: JsonAstValue): string {
  if (node.kind === 'null') return 'null'
  if (node.kind === 'string') return node.value as string
  if (node.kind === 'number' || node.kind === 'boolean') return String(node.value)
  return ''
}

function isTabularObjectArray(arr: Extract<JsonAstValue, { kind: 'array' }>): {
  readonly isTabular: boolean
  readonly headers: readonly string[]
} {
  if (arr.elements.length < 2 || arr.elements.length > 5000) {
    return { isTabular: false, headers: [] }
  }
  const keyOrder: string[] = []
  const seenHeaderSet = new Set<string>()

  for (const el of arr.elements) {
    if (el.kind !== 'object' || el.entries.length === 0 || el.duplicateKeys.length > 0) {
      return { isTabular: false, headers: [] }
    }
    for (const entry of el.entries) {
      if (!isPrimitiveAst(entry.value)) {
        return { isTabular: false, headers: [] }
      }
      if (!seenHeaderSet.has(entry.key)) {
        seenHeaderSet.add(entry.key)
        keyOrder.push(entry.key)
      }
    }
  }

  if (keyOrder.length === 0 || keyOrder.length > 32) {
    return { isTabular: false, headers: [] }
  }
  return { isTabular: true, headers: keyOrder }
}

function formatJsonAstSnippet(rawSource: string, node: JsonAstValue): string {
  return rawSource.slice(node.startOffset, node.endOffset)
}

/**
 * Source-location-preserving JSON extractor using an RFC 8259 AST parser (`parseJsonAst`)
 * that retains exact character offsets, line numbers, `jsonPath`, tabular array structures,
 * and duplicate-key warnings without relying destructively on plain `JSON.parse()`.
 */
export class JsonExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'json-extractor',
    name: 'RFC 8259 AST JSON Extractor',
    version: '1.0.0',
    supportedFormats: ['json'],
    supportedMimeTypes: ['application/json', 'text/json'],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'json'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'JSON', context)
    const lineIdx = new LineOffsetIndex(text)

    let parsedAst: ParsedJsonAstResult
    try {
      parsedAst = parseJsonAst(text, { context })
    } catch (err: unknown) {
      if (err instanceof Error && 'code' in err) {
        throw err
      }
      throw DocumentErrors.extractionMalformedInput(
        `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    const warnings: DocumentExtractionWarning[] = []
    if (parsedAst.duplicatePaths.length > 0) {
      warnings.push({
        code: 'DUPLICATE_JSON_KEY',
        message: `JSON object contains ${parsedAst.duplicatePaths.length} duplicate key occurrence(s) (e.g. ${parsedAst.duplicatePaths.slice(0, 5).join(', ')}). Preserved all occurrences via AST without silent overwrite.`
      })
    }

    const blocks: ExtractedDocumentBlock[] = []

    const emitNode = (node: JsonAstValue, jsonPath: string, keyLabel?: string): void => {
      const range = lineIdx.getLineRange(node.startOffset, node.endOffset)

      if (node.kind === 'array') {
        const tabular = isTabularObjectArray(node)
        if (tabular.isTabular) {
          const rows = node.elements.map((el) => {
            const obj = el as Extract<JsonAstValue, { kind: 'object' }>
            const valMap = new Map(obj.entries.map((e) => [e.key, stringifyPrimitive(e.value)]))
            return tabular.headers.map((h) => valMap.get(h) ?? '')
          })
          const tableLines = [
            `| ${tabular.headers.join(' | ')} |`,
            `| ${tabular.headers.map(() => '---').join(' | ')} |`,
            ...rows.map((r) => `| ${r.join(' | ')} |`)
          ]
          blocks.push({
            type: 'table',
            text: tableLines.join('\n'),
            table: {
              headers: [...tabular.headers],
              rows,
              ...(keyLabel ? { caption: keyLabel } : {})
            },
            lineStart: range.lineStart,
            lineEnd: range.lineEnd,
            location: {
              lineStart: range.lineStart,
              lineEnd: range.lineEnd,
              jsonPath
            },
            metadata: {
              jsonPath,
              offsetStart: node.startOffset,
              offsetEnd: node.endOffset
            }
          })
          return
        }
      }

      if (node.kind === 'object' && node.entries.length > 0 && jsonPath === '$') {
        // Decompose top-level keys structurally so large top-level objects map to navigable sections/paths
        const scalarPairs: Extract<JsonAstValue, { kind: 'object' }>['entries'][number][] = []

        const flushScalars = (): void => {
          if (scalarPairs.length === 0) return
          const sStart = scalarPairs[0].startOffset
          const sEnd = scalarPairs[scalarPairs.length - 1].endOffset
          const sRange = lineIdx.getLineRange(sStart, sEnd)
          const body = scalarPairs
            .map((e) => `${JSON.stringify(e.key)}: ${formatJsonAstSnippet(text, e.value)}`)
            .join('\n')
          blocks.push({
            type: 'code',
            text: body,
            code: { code: body, language: 'json' },
            lineStart: sRange.lineStart,
            lineEnd: sRange.lineEnd,
            location: {
              lineStart: sRange.lineStart,
              lineEnd: sRange.lineEnd,
              jsonPath: '$'
            },
            metadata: { jsonPath: '$', offsetStart: sStart, offsetEnd: sEnd }
          })
          scalarPairs.length = 0
        }

        const dupCounts = new Map<string, number>()
        for (const entry of node.entries) {
          if (isPrimitiveAst(entry.value) && formatJsonAstSnippet(text, entry.value).length < 256) {
            scalarPairs.push(entry)
          } else {
            flushScalars()
            const seenCount = (dupCounts.get(entry.key) ?? 0) + 1
            dupCounts.set(entry.key, seenCount)
            const childPath = entry.isDuplicateKey
              ? `$.${entry.key}[dup#${seenCount}]`
              : `$.${entry.key}`
            emitNode(entry.value, childPath, entry.key)
          }
        }
        flushScalars()
        return
      }

      const snippet = formatJsonAstSnippet(text, node)
      const decorated = keyLabel ? `${JSON.stringify(keyLabel)}: ${snippet}` : snippet
      blocks.push({
        type: 'code',
        text: decorated,
        code: { code: decorated, language: 'json' },
        lineStart: range.lineStart,
        lineEnd: range.lineEnd,
        location: {
          lineStart: range.lineStart,
          lineEnd: range.lineEnd,
          jsonPath
        },
        metadata: { jsonPath, offsetStart: node.startOffset, offsetEnd: node.endOffset }
      })
    }

    emitNode(parsedAst.root, '$')

    return {
      format: 'json',
      text,
      blocks,
      metadata: {
        encoding,
        nodeCount: parsedAst.nodeCount,
        duplicateKeyCount: parsedAst.duplicatePaths.length,
        rootKind: parsedAst.root.kind
      },
      warnings,
      quality: {
        fidelity: parsedAst.duplicatePaths.length > 0 ? 'medium' : 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: false
      },
      extractor: this.metadata
    }
  }
}
