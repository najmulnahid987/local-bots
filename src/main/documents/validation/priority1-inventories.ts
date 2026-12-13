import { parse as parseHtml } from 'parse5'
import { DOMParser } from '@xmldom/xmldom'
import yaml from 'yaml'
import { parse as parseToml } from 'smol-toml'
import type { UniversalDocument } from '../model/types'
import { decodeCsvBytes, parseRfc4180Csv } from '../extraction/csv/csv-extractor'
import { decodeTextDocumentBytes } from '../extraction/structured/text-decoding'
import type {
  IndependentContentVerification,
  SourceElementRecord,
  ExtractionDisposition
} from './types'

export interface Priority1InventoryOutcome {
  readonly expectedSearchableCharacters?: number
  readonly independentContentVerification: IndependentContentVerification
}

const MAX_VERIFY_TOKENS = 400

function normalizeForMatch(input: string): string {
  return input
    .toLowerCase()
    .replace(/\uFEFF/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildDocSearchCorpus(doc: UniversalDocument): string {
  const parts: string[] = [doc.text]
  if (doc.metadata) {
    for (const value of Object.values(doc.metadata)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        parts.push(String(value))
      }
    }
  }
  for (const block of doc.blocks) {
    parts.push(block.text)
    if (block.type === 'table') {
      if (block.headers) {
        parts.push(block.headers.join(' '))
      }
      if (block.rows) {
        for (const row of block.rows) {
          parts.push(row.join(' '))
        }
      }
    }
    if (block.location?.headingContext) parts.push(block.location.headingContext)
    if (block.location?.jsonPath) parts.push(block.location.jsonPath)
    if (block.location?.xpath) parts.push(block.location.xpath)
    if (block.location?.configPath) parts.push(block.location.configPath)
    if (block.location?.sectionName) parts.push(block.location.sectionName)
    if (block.location?.symbolName) parts.push(block.location.symbolName)
    if (block.location?.emailHeaderField) parts.push(block.location.emailHeaderField)
    if (block.metadata) {
      const metaStrings: string[] = []
      for (const value of Object.values(block.metadata)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          metaStrings.push(String(value))
        }
      }
      if (metaStrings.length > 0) parts.push(metaStrings.join(' '))
    }
  }
  return normalizeForMatch(parts.join('\n'))
}

export function verifyExpectedTokens(
  doc: UniversalDocument,
  expectedTokens: readonly string[]
): IndependentContentVerification {
  const corpus = buildDocSearchCorpus(doc)
  const uniqueTokens: string[] = []
  const seen = new Set<string>()

  for (const raw of expectedTokens) {
    const norm = normalizeForMatch(raw)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    uniqueTokens.push(norm)
    if (uniqueTokens.length >= MAX_VERIFY_TOKENS) break
  }

  if (uniqueTokens.length === 0) {
    return {
      verified: doc.blocks.length > 0,
      expectedElements: doc.blocks.length,
      matchedElements: doc.blocks.length
    }
  }

  let matched = 0
  const missingSamples: string[] = []

  for (const token of uniqueTokens) {
    if (corpus.includes(token)) {
      matched++
    } else if (missingSamples.length < 10) {
      missingSamples.push(token.slice(0, 60))
    }
  }

  return {
    verified: missingSamples.length === 0 && doc.blocks.length > 0,
    expectedElements: uniqueTokens.length,
    matchedElements: matched,
    ...(missingSamples.length > 0 ? { missingSamples } : {})
  }
}

export function recordOmittedTokens(
  records: SourceElementRecord[],
  verification: IndependentContentVerification,
  prefix: string,
  orderStart: number
): void {
  if (!verification.missingSamples || verification.missingSamples.length === 0) return
  let idx = orderStart
  for (const sample of verification.missingSamples) {
    records.push({
      id: `${prefix}-omitted-${idx}`,
      type: 'omitted_source_content',
      orderIndex: idx++,
      disposition: 'partially_extracted',
      isSearchable: true,
      details: { missingSample: sample }
    })
  }
}

function addBlockInventoryRecords(
  doc: UniversalDocument,
  records: SourceElementRecord[],
  prefix: string,
  orderStart: number
): number {
  let orderIndex = orderStart
  for (const block of doc.blocks) {
    const disposition: ExtractionDisposition =
      block.type === 'image_reference' ? 'reference_only' : 'fully_extracted'
    records.push({
      id: `${prefix}-${block.id}`,
      type: block.type,
      location: block.location,
      orderIndex: orderIndex++,
      disposition,
      blockId: block.id,
      isSearchable: block.text.length > 0 && block.type !== 'image_reference',
      characterCount: block.text.length
    })
  }
  return orderIndex
}

function recordDecodeFailure(
  format: string,
  records: SourceElementRecord[],
  limitations: string[],
  reason: string
): Priority1InventoryOutcome {
  records.push({
    id: `${format}-decode-failure`,
    type: 'decoding_error',
    orderIndex: 0,
    disposition: 'failed',
    isSearchable: false,
    warningCode: 'DECODE_FAILED',
    details: { reason }
  })
  limitations.push(reason)
  return {
    independentContentVerification: {
      verified: false,
      expectedElements: 1,
      matchedElements: 0,
      missingSamples: [reason]
    }
  }
}

function safeDecodeText(
  bytes: Uint8Array | Buffer,
  formatLabel: string,
  allowEscByte = false
): { ok: true; text: string } | { ok: false; reason: string } {
  try {
    const decoded = decodeTextDocumentBytes(bytes, formatLabel, undefined, { allowEscByte })
    return { ok: true, text: decoded.text }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

// ---------------------------------------------------------------------------
// 1. HTML Independent Inventory
// ---------------------------------------------------------------------------
interface HtmlNodeLike {
  nodeName?: string
  value?: string
  attrs?: Array<{ name: string; value: string }>
  childNodes?: HtmlNodeLike[]
}

export function generateHtmlInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'HTML')
  if (!decoded.ok) return recordDecodeFailure('html', records, limitations, decoded.reason)

  const expectedTokens: string[] = []
  let scriptOrStyleCount = 0
  let imageCount = 0
  let expectedHeadings = 0
  let expectedTables = 0

  const root = parseHtml(decoded.text) as unknown as HtmlNodeLike

  const collectText = (node: HtmlNodeLike): string => {
    if (node.nodeName === '#text' && typeof node.value === 'string') {
      return node.value
    }
    if (node.nodeName === 'script' || node.nodeName === 'style' || node.nodeName === 'noscript') {
      return ''
    }
    let out = ''
    for (const child of node.childNodes ?? []) {
      out += ' ' + collectText(child)
    }
    return out
  }

  const walk = (node: HtmlNodeLike): void => {
    const tag = node.nodeName ?? ''
    if (tag === 'script' || tag === 'style' || tag === 'noscript') {
      const inner = (node.childNodes ?? []).map((c) => c.value ?? '').join('')
      if (inner.trim().length > 0) {
        scriptOrStyleCount++
      }
      return
    }
    if (tag === 'img') {
      imageCount++
      const alt = node.attrs?.find((a) => a.name.toLowerCase() === 'alt')?.value?.trim()
      if (alt) expectedTokens.push(alt)
      return
    }
    if (/^h[1-6]$/.test(tag)) {
      const text = collectText(node).trim()
      if (text) {
        expectedHeadings++
        expectedTokens.push(text)
      }
      return
    }
    if (tag === 'title' || tag === 'p' || tag === 'pre' || tag === 'li') {
      const text = collectText(node).trim()
      if (text) expectedTokens.push(text)
      return
    }
    if (tag === 'table') {
      expectedTables++
    }
    if (tag === 'th' || tag === 'td') {
      const text = collectText(node).trim()
      if (text) expectedTokens.push(text)
      return
    }
    for (const child of node.childNodes ?? []) {
      walk(child)
    }
  }

  walk(root)

  let orderIndex = addBlockInventoryRecords(doc, records, 'html', 0)

  if (scriptOrStyleCount > 0) {
    records.push({
      id: `html-excluded-scripts-styles`,
      type: 'excluded_script_or_style',
      orderIndex: orderIndex++,
      disposition: 'unsupported',
      isSearchable: false,
      details: { count: scriptOrStyleCount, intentionallyExcluded: true }
    })
  }

  if (imageCount > 0 && !doc.blocks.some((b) => b.type === 'image_reference')) {
    records.push({
      id: `html-omitted-image-refs`,
      type: 'image',
      orderIndex: orderIndex++,
      disposition: 'reference_only',
      isSearchable: false,
      details: { count: imageCount }
    })
  }

  const actualHeadings = doc.blocks.filter((b) => b.type === 'heading').length
  if (expectedHeadings > actualHeadings) {
    records.push({
      id: `html-missing-headings`,
      type: 'heading',
      orderIndex: orderIndex++,
      disposition: 'partially_extracted',
      isSearchable: true,
      details: { expectedHeadings, actualHeadings }
    })
  }

  const actualTables = doc.blocks.filter((b) => b.type === 'table').length
  if (expectedTables > actualTables) {
    records.push({
      id: `html-missing-tables`,
      type: 'table',
      orderIndex: orderIndex++,
      disposition: 'partially_extracted',
      isSearchable: true,
      details: { expectedTables, actualTables }
    })
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'html', orderIndex)

  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 2. JSON Independent Inventory
// ---------------------------------------------------------------------------
function collectJsonExpectedTokens(value: unknown, tokens: string[], depth = 0): void {
  if (depth > 32 || tokens.length >= MAX_VERIFY_TOKENS) return
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    const s = String(value).trim()
    if (s.length > 0 && s.length <= 200) tokens.push(s)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonExpectedTokens(item, tokens, depth + 1)
      if (tokens.length >= MAX_VERIFY_TOKENS) break
    }
    return
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.trim()) tokens.push(k)
      collectJsonExpectedTokens(v, tokens, depth + 1)
      if (tokens.length >= MAX_VERIFY_TOKENS) break
    }
  }
}

export function generateJsonInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'JSON')
  if (!decoded.ok) return recordDecodeFailure('json', records, limitations, decoded.reason)

  const orderIndex = addBlockInventoryRecords(doc, records, 'json', 0)

  try {
    const parsed = JSON.parse(decoded.text) as unknown
    const tokens: string[] = []
    collectJsonExpectedTokens(parsed, tokens)
    const verification = verifyExpectedTokens(doc, tokens)
    recordOmittedTokens(records, verification, 'json', orderIndex)
    return {
      expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
      independentContentVerification: verification
    }
  } catch (err) {
    limitations.push(
      `Malformed JSON detected independently: ${err instanceof Error ? err.message : String(err)}`
    )
    const hasTextFallback = doc.blocks.length > 0 && doc.text.trim().length > 0
    records.push({
      id: 'json-malformed-source',
      type: 'malformed_json',
      orderIndex,
      disposition: hasTextFallback ? 'text_preserved_unparsed' : 'failed',
      isSearchable: hasTextFallback,
      warningCode: 'MALFORMED_JSON'
    })
    return {
      independentContentVerification: {
        verified: hasTextFallback,
        expectedElements: 1,
        matchedElements: hasTextFallback ? 1 : 0
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 3. JSONL Independent Inventory
// ---------------------------------------------------------------------------
export function generateJsonlInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'JSONL')
  if (!decoded.ok) return recordDecodeFailure('jsonl', records, limitations, decoded.reason)

  let orderIndex = addBlockInventoryRecords(doc, records, 'jsonl', 0)
  const lines = decoded.text.split('\n').filter((l) => l.trim().length > 0)
  const expectedTokens: string[] = []
  let validCount = 0
  let malformedCount = 0

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown
      validCount++
      collectJsonExpectedTokens(parsed, expectedTokens)
    } catch {
      malformedCount++
      const snippet = line.trim().slice(0, 80)
      if (snippet) expectedTokens.push(snippet)
    }
  }

  if (malformedCount > 0) {
    const preserved = doc.blocks.some((b) =>
      lines.some((l) => b.text.includes(l.trim().slice(0, 24)))
    )
    records.push({
      id: 'jsonl-malformed-lines',
      type: 'malformed_record',
      orderIndex: orderIndex++,
      disposition: preserved ? 'text_preserved_unparsed' : 'failed',
      isSearchable: preserved,
      details: { malformedCount, validCount }
    })
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'jsonl', orderIndex)

  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 4. XML Independent Inventory (XXE/DTD safe)
// ---------------------------------------------------------------------------
export function generateXmlInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'XML')
  if (!decoded.ok) return recordDecodeFailure('xml', records, limitations, decoded.reason)

  let orderIndex = addBlockInventoryRecords(doc, records, 'xml', 0)

  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(decoded.text)) {
    records.push({
      id: 'xml-security-rejected-dtd',
      type: 'dtd_or_entity_declaration',
      orderIndex,
      disposition: 'unsupported',
      isSearchable: false,
      warningCode: 'SECURITY_DTD_REJECTED',
      details: { securityRejected: true }
    })
    return {
      independentContentVerification: {
        verified: false,
        expectedElements: 1,
        matchedElements: 0,
        missingSamples: ['DTD/ENTITY declarations rejected for XML security']
      }
    }
  }

  const expectedTokens: string[] = []
  try {
    const parserErrors: string[] = []
    const parser = new DOMParser({
      locator: {},
      errorHandler: {
        error: (msg: string) => {
          parserErrors.push(String(msg).trim())
        },
        fatalError: (msg: string) => {
          parserErrors.push(String(msg).trim())
        }
      }
    })
    const xmlDoc = parser.parseFromString(decoded.text, 'text/xml')

    const walkXml = (node: Node): void => {
      if (expectedTokens.length >= MAX_VERIFY_TOKENS) return
      if (node.nodeType === 1) {
        const el = node as Element
        if (el.tagName) expectedTokens.push(el.tagName)
        if (el.attributes) {
          for (let i = 0; i < el.attributes.length; i++) {
            const attr = el.attributes.item(i)
            if (attr) {
              expectedTokens.push(attr.name)
              if (attr.value.trim() && attr.value.length <= 160) {
                expectedTokens.push(attr.value.trim())
              }
            }
          }
        }
      } else if (node.nodeType === 3 || node.nodeType === 4) {
        const txt = (node.nodeValue ?? '').trim()
        if (txt && txt.length <= 200) expectedTokens.push(txt)
      }
      if (node.childNodes) {
        for (let i = 0; i < node.childNodes.length; i++) {
          const child = node.childNodes.item(i)
          if (child) walkXml(child)
        }
      }
    }

    if (xmlDoc?.documentElement) {
      walkXml(xmlDoc.documentElement as unknown as Node)
    }
    if (parserErrors.length > 0 && expectedTokens.length === 0) {
      records.push({
        id: 'xml-parse-warning',
        type: 'malformed_xml',
        orderIndex: orderIndex++,
        disposition: doc.blocks.length > 0 ? 'text_preserved_unparsed' : 'failed',
        isSearchable: doc.blocks.length > 0
      })
    }
  } catch (err) {
    limitations.push(`XML parse fallback: ${err instanceof Error ? err.message : String(err)}`)
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'xml', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 5. YAML / TOML / INI Independent Inventories
// ---------------------------------------------------------------------------
export function generateYamlInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'YAML')
  if (!decoded.ok) return recordDecodeFailure('yaml', records, limitations, decoded.reason)

  let orderIndex = addBlockInventoryRecords(doc, records, 'yaml', 0)
  const expectedTokens: string[] = []

  try {
    const docs = yaml.parseAllDocuments(decoded.text, { schema: 'core' })
    let hasYamlError = false
    for (const yDoc of docs) {
      if (yDoc.errors.length > 0) hasYamlError = true
      const jsVal = yDoc.toJS({ maxAliasCount: 25 }) as unknown
      collectJsonExpectedTokens(jsVal, expectedTokens)
    }
    if (hasYamlError) {
      records.push({
        id: 'yaml-syntax-warning',
        type: 'malformed_yaml',
        orderIndex: orderIndex++,
        disposition: doc.blocks.length > 0 ? 'text_preserved_unparsed' : 'failed',
        isSearchable: doc.blocks.length > 0
      })
    }
  } catch (err) {
    limitations.push(
      `YAML independent parse error: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'yaml', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

export function generateTomlInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'TOML')
  if (!decoded.ok) return recordDecodeFailure('toml', records, limitations, decoded.reason)

  let orderIndex = addBlockInventoryRecords(doc, records, 'toml', 0)
  const expectedTokens: string[] = []

  try {
    const parsed = parseToml(decoded.text)
    collectJsonExpectedTokens(parsed, expectedTokens)
  } catch (err) {
    limitations.push(
      `TOML independent parse error: ${err instanceof Error ? err.message : String(err)}`
    )
    const preserved = doc.blocks.length > 0
    records.push({
      id: 'toml-syntax-error',
      type: 'malformed_toml',
      orderIndex: orderIndex++,
      disposition: preserved ? 'text_preserved_unparsed' : 'failed',
      isSearchable: preserved
    })
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'toml', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

export function generateIniInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'INI')
  if (!decoded.ok) return recordDecodeFailure('ini', records, limitations, decoded.reason)

  const orderIndex = addBlockInventoryRecords(doc, records, 'ini', 0)
  const expectedTokens: string[] = []

  for (const rawLine of decoded.text.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue
    const secMatch = trimmed.match(/^\[([^\]]+)\]$/)
    if (secMatch) {
      expectedTokens.push(secMatch[1].trim())
      continue
    }
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx > 0) {
      const k = trimmed.slice(0, eqIdx).trim()
      const v = trimmed.slice(eqIdx + 1).trim()
      if (k) expectedTokens.push(k)
      if (v) expectedTokens.push(v)
    }
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'ini', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 6. TSV Tabular Independent Inventory
// ---------------------------------------------------------------------------
export function generateTsvInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  let decodedText: string
  try {
    decodedText = decodeCsvBytes(bytes).text
  } catch (err) {
    return recordDecodeFailure(
      'tsv',
      records,
      limitations,
      err instanceof Error ? err.message : 'TSV decoding failed.'
    )
  }

  const parsed = parseRfc4180Csv(decodedText, { delimiter: '\t' })
  const expectedTokens: string[] = []
  let expectedNonEmptyRows = 0

  for (const row of parsed.rows) {
    const hasNonEmpty = row.some((cell) => cell.trim().length > 0)
    if (!hasNonEmpty) continue
    expectedNonEmptyRows++
    for (const cell of row) {
      if (cell.trim().length > 0) expectedTokens.push(cell.trim())
    }
  }

  let orderIndex = addBlockInventoryRecords(doc, records, 'tsv', 0)

  if (parsed.hasUnclosedQuote) {
    records.push({
      id: 'tsv-unclosed-quote',
      type: 'malformed_tsv',
      orderIndex: orderIndex++,
      disposition: doc.blocks.length > 0 ? 'text_preserved_unparsed' : 'failed',
      isSearchable: doc.blocks.length > 0
    })
  }

  const tableBlocks = doc.blocks.filter((b) => b.type === 'table')
  const extractedTableRowCount = tableBlocks.reduce(
    (sum, b) => sum + (b.headers && b.headers.length > 0 ? 1 : 0) + (b.rows?.length ?? 0),
    0
  )
  if (tableBlocks.length > 0 && expectedNonEmptyRows > extractedTableRowCount) {
    records.push({
      id: 'tsv-omitted-rows',
      type: 'tabular_rows',
      orderIndex: orderIndex++,
      disposition: 'partially_extracted',
      isSearchable: true,
      details: { expectedRows: expectedNonEmptyRows, extractedRows: extractedTableRowCount }
    })
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'tsv', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 7. Source Code (JS/JSX/TS/TSX/PY) & SQL Independent Inventories
// ---------------------------------------------------------------------------
export function generateCodeInventory(
  format: string,
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, format.toUpperCase())
  if (!decoded.ok) return recordDecodeFailure(format, records, limitations, decoded.reason)

  let orderIndex = addBlockInventoryRecords(doc, records, format, 0)
  const expectedTokens: string[] = []

  const declPatterns =
    format === 'py'
      ? [/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/, /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/]
      : [
          /\b(?:function|class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
          /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/
        ]

  for (const line of decoded.text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    expectedTokens.push(trimmed.slice(0, 120))
    for (const pat of declPatterns) {
      const m = trimmed.match(pat)
      if (m?.[1]) expectedTokens.push(m[1])
    }
  }

  const hasFallbackWarning = doc.warnings.some(
    (w) => w.code.toUpperCase().includes('FALLBACK') || w.code.toUpperCase().includes('PARSE')
  )
  if (hasFallbackWarning) {
    const allLinesPreserved = verifyExpectedTokens(doc, expectedTokens).verified
    records.push({
      id: `${format}-syntax-fallback`,
      type: 'syntax_fallback',
      orderIndex: orderIndex++,
      disposition: allLinesPreserved ? 'text_preserved_unparsed' : 'failed',
      isSearchable: allLinesPreserved
    })
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, format, orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

export function generateSqlInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'SQL')
  if (!decoded.ok) return recordDecodeFailure('sql', records, limitations, decoded.reason)

  const orderIndex = addBlockInventoryRecords(doc, records, 'sql', 0)
  const expectedTokens: string[] = []

  for (const line of decoded.text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    expectedTokens.push(trimmed.slice(0, 120))
    const objMatch = trimmed.match(
      /\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|VIEW|INDEX|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."`]+)/i
    )
    if (objMatch?.[1]) {
      expectedTokens.push(objMatch[1].replace(/["`]/g, ''))
    }
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'sql', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 8. LOG Independent Inventory
// ---------------------------------------------------------------------------
export function generateLogInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'LOG', true)
  if (!decoded.ok) return recordDecodeFailure('log', records, limitations, decoded.reason)

  const orderIndex = addBlockInventoryRecords(doc, records, 'log', 0)
  // eslint-disable-next-line no-control-regex
  const ansiRegex = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
  const expectedTokens: string[] = []

  for (const line of decoded.text.split('\n')) {
    const clean = line.replace(ansiRegex, '').trim()
    if (!clean) continue
    expectedTokens.push(clean.slice(0, 120))
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'log', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}

// ---------------------------------------------------------------------------
// 9. EML Email Independent Inventory
// ---------------------------------------------------------------------------
export function generateEmailInventory(
  bytes: Uint8Array | Buffer,
  doc: UniversalDocument,
  records: SourceElementRecord[],
  limitations: string[]
): Priority1InventoryOutcome {
  const decoded = safeDecodeText(bytes, 'EML')
  if (!decoded.ok) return recordDecodeFailure('eml', records, limitations, decoded.reason)

  let orderIndex = addBlockInventoryRecords(doc, records, 'eml', 0)
  const expectedTokens: string[] = []

  // Split RFC 5322 header section from body at first blank line
  const headerEndIdx = decoded.text.indexOf('\n\n')
  const headerRaw = headerEndIdx >= 0 ? decoded.text.slice(0, headerEndIdx) : decoded.text
  const bodyRaw = headerEndIdx >= 0 ? decoded.text.slice(headerEndIdx + 2) : ''

  // Unfold folded headers and check Subject / From / To / Date
  const unfolded = headerRaw.replace(/\n[ \t]+/g, ' ')
  for (const line of unfolded.split('\n')) {
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const key = line.slice(0, colonIdx).trim().toLowerCase()
    const val = line.slice(colonIdx + 1).trim()
    if ((key === 'subject' || key === 'from' || key === 'to') && val && !val.includes('=?')) {
      expectedTokens.push(val.slice(0, 120))
    }
  }

  // Detect MIME binary attachments referenced in raw source
  const attachmentMatches = bodyRaw.match(/Content-Disposition:\s*attachment\b/gi)
  if (attachmentMatches && attachmentMatches.length > 0) {
    if (!doc.blocks.some((b) => (b.metadata as { isAttachment?: boolean })?.isAttachment)) {
      records.push({
        id: 'eml-attachment-ref',
        type: 'email_attachment_metadata',
        orderIndex: orderIndex++,
        disposition: 'reference_only',
        isSearchable: false,
        details: { count: attachmentMatches.length }
      })
    }
  }

  // Extract clean plain body lines when not base64-encoded
  if (!/Content-Transfer-Encoding:\s*base64/i.test(decoded.text)) {
    for (const line of bodyRaw.split('\n')) {
      const t = line.trim()
      if (
        !t ||
        t.startsWith('--') ||
        /^(?:Content-Type|Content-Transfer-Encoding|Content-Disposition):/i.test(t)
      ) {
        continue
      }
      const stripped = t.replace(/<[^>]+>/g, ' ').trim()
      if (stripped.length >= 3) {
        expectedTokens.push(stripped.slice(0, 120))
      }
    }
  }

  const verification = verifyExpectedTokens(doc, expectedTokens)
  recordOmittedTokens(records, verification, 'eml', orderIndex)
  return {
    expectedSearchableCharacters: doc.blocks.reduce((sum, b) => sum + b.text.length, 0),
    independentContentVerification: verification
  }
}
