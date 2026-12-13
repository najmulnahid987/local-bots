export interface CitationLineRange {
  readonly start: number
  readonly end: number
}

export interface ChunkLocationExtraction {
  readonly lineRange: CitationLineRange | null
  readonly locationLabel: string | null
  readonly structuredProvenance: Readonly<Record<string, unknown>> | null
}

function asPositiveInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isInteger(val) && val >= 1 ? val : null
}

function asNonNegativeInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isInteger(val) && val >= 0 ? val : null
}

function asNonEmptyStr(val: unknown, maxLen = 120): string | null {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  if (!trimmed) return null
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed
}

function formatLineLabel(range: CitationLineRange | null): string | null {
  if (!range) return null
  return range.start === range.end ? `Line ${range.start}` : `Lines ${range.start}–${range.end}`
}

function toColumnLetter(oneBasedIndex: number): string {
  let n = oneBasedIndex
  let col = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    col = String.fromCharCode(65 + rem) + col
    n = Math.floor((n - 1) / 26)
  }
  return col || 'A'
}

function extractLineRangeFromMetadata(meta: Record<string, unknown>): CitationLineRange | null {
  const directStart = asPositiveInt(meta.lineStart) ?? asPositiveInt(meta.declarationLineStart)
  const directEnd = asPositiveInt(meta.lineEnd) ?? asPositiveInt(meta.declarationLineEnd)
  if (directStart !== null) {
    return {
      start: directStart,
      end: directEnd !== null && directEnd >= directStart ? directEnd : directStart
    }
  }

  const loc = meta.sourceLocation as Record<string, unknown> | undefined
  if (loc && typeof loc === 'object') {
    const locStart = asPositiveInt(loc.lineStart) ?? asPositiveInt(loc.declarationLineStart)
    const locEnd = asPositiveInt(loc.lineEnd) ?? asPositiveInt(loc.declarationLineEnd)
    if (locStart !== null) {
      return { start: locStart, end: locEnd !== null && locEnd >= locStart ? locEnd : locStart }
    }
  }

  const locs = meta.sourceLocations
  if (Array.isArray(locs) && locs.length > 0) {
    let minStart: number | null = null
    let maxEnd: number | null = null
    for (const entry of locs) {
      if (!entry || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      const s = asPositiveInt(rec.lineStart) ?? asPositiveInt(rec.declarationLineStart)
      const e = asPositiveInt(rec.lineEnd) ?? asPositiveInt(rec.declarationLineEnd) ?? s
      if (s !== null) {
        minStart = minStart === null ? s : Math.min(minStart, s)
      }
      if (e !== null) {
        maxEnd = maxEnd === null ? e : Math.max(maxEnd, e)
      }
    }
    if (minStart !== null) {
      return { start: minStart, end: maxEnd !== null && maxEnd >= minStart ? maxEnd : minStart }
    }
  }

  return null
}

const PROVENANCE_KEYS = [
  'jsonPath',
  'recordIndex',
  'recordStart',
  'recordEnd',
  'xpath',
  'xmlTag',
  'xmlNamespace',
  'configPath',
  'sectionName',
  'keyPath',
  'tablePath',
  'language',
  'symbolName',
  'symbolKind',
  'scopePath',
  'qualifiedName',
  'declarationLineStart',
  'declarationLineEnd',
  'sheetName',
  'startRow',
  'endRow',
  'rowStart',
  'rowEnd',
  'slideNumber',
  'slideTitle',
  'timestamp',
  'logLevel',
  'logger',
  'traceId',
  'correlationId',
  'eventIndex',
  'mimePartId',
  'mimeContentType',
  'emailHeaderField',
  'emailSubject',
  'emailFrom',
  'emailDate',
  'htmlTag',
  'semanticRole'
] as const

/**
 * Extracts authentic line ranges, compact format-aware UI location labels, and concise
 * structured provenance from persisted chunk metadata without fabricating missing fields.
 */
export function extractChunkLocationMetadata(
  fileType: string,
  meta: Record<string, unknown>,
  pageNumber: number | null,
  headingPath: readonly string[] | null
): ChunkLocationExtraction {
  const fmt = fileType.toLowerCase().trim()
  const lineRange = extractLineRangeFromMetadata(meta)
  const srcLoc = (meta.sourceLocation as Record<string, unknown> | undefined) ?? {}

  const provenance: Record<string, unknown> = {}
  for (const key of PROVENANCE_KEYS) {
    const raw = meta[key] ?? srcLoc[key]
    if (typeof raw === 'string') {
      const s = raw.trim()
      if (s.length > 0) provenance[key] = s.slice(0, 200)
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      provenance[key] = raw
    } else if (typeof raw === 'boolean') {
      provenance[key] = raw
    }
  }
  if (lineRange && provenance.lineStart === undefined) {
    provenance.lineStart = lineRange.start
    provenance.lineEnd = lineRange.end
  }

  const parts: string[] = []
  const linePart = formatLineLabel(lineRange)
  const headingText =
    headingPath && headingPath.length > 0 ? headingPath.slice(-2).join(' > ') : null

  const rStart =
    asPositiveInt(meta.rowStart) ?? asPositiveInt(meta.startRow) ?? asPositiveInt(srcLoc.rowNumber)
  const rEnd = asPositiveInt(meta.rowEnd) ?? asPositiveInt(meta.endRow) ?? rStart
  const rowLabel =
    rStart !== null
      ? rEnd !== null && rEnd > rStart
        ? `Rows ${rStart}–${rEnd}`
        : `Row ${rStart}`
      : null

  const colCount = asPositiveInt(meta.columnCount)
  const colLabel =
    colCount !== null ? (colCount === 1 ? 'Col A' : `Cols A–${toColumnLetter(colCount)}`) : null

  switch (fmt) {
    case 'pdf': {
      if (pageNumber !== null) parts.push(`Page ${pageNumber}`)
      else if (headingText) parts.push(headingText)
      break
    }
    case 'pptx': {
      const slideNum = asPositiveInt(meta.slideNumber) ?? pageNumber
      const slideTitle = asNonEmptyStr(meta.slideTitle, 60)
      if (slideNum !== null) {
        parts.push(slideTitle ? `Slide ${slideNum}: ${slideTitle}` : `Slide ${slideNum}`)
      }
      break
    }
    case 'xlsx': {
      const sheetName = asNonEmptyStr(meta.sheetName, 50) ?? asNonEmptyStr(srcLoc.sheetName, 50)
      if (sheetName) parts.push(sheetName)
      if (rowLabel) parts.push(rowLabel)
      if (colLabel) parts.push(colLabel)
      break
    }
    case 'csv':
    case 'tsv': {
      if (rowLabel) parts.push(rowLabel)
      if (colLabel) parts.push(colLabel)
      if (!rowLabel && linePart) parts.push(linePart)
      break
    }
    case 'json': {
      const jp = asNonEmptyStr(meta.jsonPath, 80) ?? asNonEmptyStr(srcLoc.jsonPath, 80)
      if (jp) parts.push(jp)
      if (linePart) parts.push(linePart)
      break
    }
    case 'jsonl': {
      const recIdx = asNonNegativeInt(meta.recordIndex) ?? asNonNegativeInt(srcLoc.recordIndex)
      const recStart = asNonNegativeInt(meta.recordStart)
      const recEnd = asNonNegativeInt(meta.recordEnd)
      if (recIdx !== null) {
        parts.push(`Record #${recIdx + 1}`)
      } else if (recStart !== null) {
        parts.push(
          recEnd !== null && recEnd > recStart
            ? `Records #${recStart + 1}–${recEnd + 1}`
            : `Record #${recStart + 1}`
        )
      }
      const jp = asNonEmptyStr(meta.jsonPath, 60)
      if (jp) parts.push(jp)
      if (linePart) parts.push(linePart)
      break
    }
    case 'xml': {
      const xp =
        asNonEmptyStr(meta.xpath, 80) ??
        asNonEmptyStr(srcLoc.xpath, 80) ??
        asNonEmptyStr(meta.xmlTag, 60)
      if (xp) parts.push(xp)
      if (linePart) parts.push(linePart)
      break
    }
    case 'yaml': {
      const cp =
        asNonEmptyStr(meta.configPath, 80) ??
        asNonEmptyStr(meta.sectionName, 60) ??
        asNonEmptyStr(meta.keyPath, 60)
      if (cp) parts.push(cp)
      if (linePart) parts.push(linePart)
      break
    }
    case 'toml': {
      const tp =
        asNonEmptyStr(meta.tablePath, 80) ??
        asNonEmptyStr(meta.configPath, 80) ??
        asNonEmptyStr(meta.sectionName, 60)
      if (tp) parts.push(tp)
      if (linePart) parts.push(linePart)
      break
    }
    case 'ini': {
      const sec = asNonEmptyStr(meta.sectionName, 60) ?? asNonEmptyStr(meta.configPath, 80)
      if (sec) parts.push(sec)
      if (linePart) parts.push(linePart)
      break
    }
    case 'js':
    case 'jsx':
    case 'ts':
    case 'tsx':
    case 'py': {
      const sym =
        asNonEmptyStr(meta.qualifiedName, 80) ??
        asNonEmptyStr(meta.symbolName, 60) ??
        asNonEmptyStr(srcLoc.symbolName, 60) ??
        headingText
      if (sym) parts.push(sym)
      if (linePart) parts.push(linePart)
      break
    }
    case 'sql': {
      const obj =
        asNonEmptyStr(meta.qualifiedName, 70) ?? asNonEmptyStr(meta.symbolName, 60) ?? headingText
      if (obj) parts.push(obj)
      if (linePart) parts.push(linePart)
      break
    }
    case 'log': {
      const lvl = asNonEmptyStr(meta.logLevel, 20)
      const ts = asNonEmptyStr(meta.timestamp, 32)
      if (lvl) parts.push(lvl)
      if (ts) parts.push(ts)
      if (linePart) parts.push(linePart)
      break
    }
    case 'eml': {
      const subj = asNonEmptyStr(meta.emailSubject, 55)
      const partId = asNonEmptyStr(meta.mimePartId, 24)
      const ctype = asNonEmptyStr(meta.mimeContentType, 40)
      if (subj) parts.push(subj)
      if (partId) parts.push(`MIME Part ${partId}`)
      if (ctype) parts.push(ctype)
      break
    }
    case 'html': {
      const role = asNonEmptyStr(meta.semanticRole, 30) ?? asNonEmptyStr(meta.htmlTag, 20)
      if (headingText) parts.push(headingText)
      else if (role) parts.push(`<${role}>`)
      if (linePart) parts.push(linePart)
      break
    }
    case 'md': {
      if (headingText) parts.push(headingText)
      if (linePart) parts.push(linePart)
      break
    }
    default: {
      if (headingText) parts.push(headingText)
      if (linePart) parts.push(linePart)
      break
    }
  }

  const label = parts.length > 0 ? parts.join(' · ').slice(0, 200) : null

  return {
    lineRange,
    locationLabel: label,
    structuredProvenance: Object.keys(provenance).length > 0 ? provenance : null
  }
}
