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
  LineOffsetIndex
} from '../structured/text-decoding'

interface ClassifiedSqlStatement {
  readonly statementType: string
  readonly objectType?: string
  readonly objectName?: string
  readonly schemaName?: string
}

function classifySqlStatement(statement: string): ClassifiedSqlStatement {
  // Strip leading comments to inspect opening SQL keywords
  const stripped = statement.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/g, '').trim()

  const ddlMatch = stripped.match(
    /^(CREATE(?:\s+OR\s+REPLACE)?(?:\s+TEMP(?:ORARY)?)?|ALTER|DROP)\s+(UNIQUE\s+)?(TABLE|VIEW|INDEX|TRIGGER|FUNCTION|PROCEDURE|SCHEMA|TYPE|SEQUENCE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:(?:(["`[])?([a-zA-Z_][\w$]*)\4["`\]]?\.)?(["`[])?([a-zA-Z_][\w$]*)\6["`\]]?)/i
  )
  if (ddlMatch) {
    return {
      statementType: ddlMatch[1].replace(/\s+/g, ' ').toUpperCase(),
      objectType: ddlMatch[3].toLowerCase(),
      schemaName: ddlMatch[5] || undefined,
      objectName: ddlMatch[7]
    }
  }

  const insertMatch = stripped.match(
    /^INSERT\s+(?:INTO\s+)?(?:(?:(["`[])?([a-zA-Z_][\w$]*)\1["`\]]?\.)?(["`[])?([a-zA-Z_][\w$]*)\3["`\]]?)/i
  )
  if (insertMatch) {
    return {
      statementType: 'INSERT',
      objectType: 'table',
      schemaName: insertMatch[2] || undefined,
      objectName: insertMatch[4]
    }
  }

  const updateMatch = stripped.match(
    /^UPDATE\s+(?:(?:(["`[])?([a-zA-Z_][\w$]*)\1["`\]]?\.)?(["`[])?([a-zA-Z_][\w$]*)\3["`\]]?)/i
  )
  if (updateMatch) {
    return {
      statementType: 'UPDATE',
      objectType: 'table',
      schemaName: updateMatch[2] || undefined,
      objectName: updateMatch[4]
    }
  }

  const deleteMatch = stripped.match(
    /^DELETE\s+FROM\s+(?:(?:(["`[])?([a-zA-Z_][\w$]*)\1["`\]]?\.)?(["`[])?([a-zA-Z_][\w$]*)\3["`\]]?)/i
  )
  if (deleteMatch) {
    return {
      statementType: 'DELETE',
      objectType: 'table',
      schemaName: deleteMatch[2] || undefined,
      objectName: deleteMatch[4]
    }
  }

  const selectMatch = stripped.match(/^(WITH|SELECT)\b/i)
  if (selectMatch) {
    return {
      statementType: selectMatch[1].toUpperCase(),
      objectType: 'query'
    }
  }

  const firstKw = stripped.match(/^([a-zA-Z_]+)/)
  return {
    statementType: firstKw ? firstKw[1].toUpperCase() : 'STATEMENT'
  }
}

/**
 * Lexical static SQL (`.sql`) statement extractor.
 *
 * Security & Safety Guarantees:
 * - Strictly static lexical scanning: NEVER executes SQL against Orbit's SQLite DB or any external engine.
 * - Understands `--` line comments, `/* ... *\/` block comments, single-quoted strings (`''`),
 *   quoted identifiers (`"..."`, `` `...` ``, `[...]`), dollar-quoted blocks (`$$...$$`, `$tag$...$tag$`),
 *   and `BEGIN ... END` compound blocks without prematurely splitting at inner semicolons.
 * - Reports unclosed quotes, unclosed block comments, or unbalanced `BEGIN/END` via warnings.
 */
export class SqlExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'sql-extractor',
    name: 'Lexical SQL Statement Extractor',
    version: '1.0.0',
    supportedFormats: ['sql'],
    supportedMimeTypes: ['application/sql', 'text/x-sql'],
    isHeavy: false,
    requiresUtilityProcess: false
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'sql'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'SQL', context)
    const lineIdx = new LineOffsetIndex(text)
    const warnings: DocumentExtractionWarning[] = []
    const blocks: ExtractedDocumentBlock[] = []

    interface StatementSlice {
      readonly start: number
      readonly end: number
    }

    const statements: StatementSlice[] = []
    let stmtStart = 0
    let pos = 0
    const len = text.length
    let beginDepth = 0
    let unclosedString = false
    let unclosedBlockComment = false
    let unclosedDollarQuote = false

    const skipWhitespace = (): void => {
      while (stmtStart < len && /\s/.test(text[stmtStart])) {
        stmtStart++
      }
    }

    while (pos < len) {
      if (pos % 4000 === 0) checkExtractionAbort(context)
      const ch = text[pos]

      // Line comment: -- ...
      if (ch === '-' && text[pos + 1] === '-') {
        const nl = text.indexOf('\n', pos + 2)
        pos = nl === -1 ? len : nl + 1
        continue
      }

      // Block comment: /* ... */
      if (ch === '/' && text[pos + 1] === '*') {
        const close = text.indexOf('*/', pos + 2)
        if (close === -1) {
          unclosedBlockComment = true
          pos = len
        } else {
          pos = close + 2
        }
        continue
      }

      // Single-quoted string literal ('...' with '' escapes)
      if (ch === "'") {
        pos++
        let closed = false
        while (pos < len) {
          if (text[pos] === "'") {
            if (text[pos + 1] === "'") {
              pos += 2
              continue
            }
            pos++
            closed = true
            break
          }
          pos++
        }
        if (!closed) unclosedString = true
        continue
      }

      // Quoted identifier: "...", `...`, [...]
      if (ch === '"' || ch === '`') {
        const q = ch
        pos++
        let closed = false
        while (pos < len) {
          if (text[pos] === q) {
            if (text[pos + 1] === q) {
              pos += 2
              continue
            }
            pos++
            closed = true
            break
          }
          pos++
        }
        if (!closed) unclosedString = true
        continue
      }

      // Dollar-quoted PostgreSQL strings: $$...$$ or $tag$...$tag$
      if (ch === '$') {
        const dMatch = text.slice(pos).match(/^\$([a-zA-Z_][a-zA-Z0-9_]*)?\$/)
        if (dMatch) {
          const delim = dMatch[0]
          const close = text.indexOf(delim, pos + delim.length)
          if (close === -1) {
            unclosedDollarQuote = true
            pos = len
          } else {
            pos = close + delim.length
          }
          continue
        }
      }

      // Word token inspection for BEGIN / END compound blocks (do not match BEGIN TRANSACTION)
      if (/[a-zA-Z_]/.test(ch)) {
        const wordStart = pos
        while (pos < len && /[a-zA-Z0-9_$]/.test(text[pos])) {
          pos++
        }
        const word = text.slice(wordStart, pos).toUpperCase()
        if (word === 'BEGIN') {
          const after = text.slice(pos).trimStart()
          if (!/^(?:TRANSACTION|WORK|IMMEDIATE|DEFERRED|EXCLUSIVE)\b/i.test(after)) {
            beginDepth++
          }
        } else if (word === 'END' && beginDepth > 0) {
          beginDepth--
        }
        continue
      }

      if (ch === ';' && beginDepth === 0) {
        pos++
        skipWhitespace()
        if (pos > stmtStart) {
          statements.push({ start: stmtStart, end: pos })
        }
        stmtStart = pos
        continue
      }

      pos++
    }

    skipWhitespace()
    if (pos > stmtStart) {
      statements.push({ start: stmtStart, end: pos })
    }

    if (unclosedString) {
      warnings.push({
        code: 'MALFORMED_SQL_UNCLOSED_STRING',
        message:
          'SQL script contains an unclosed string or quoted identifier; statement preserved up to EOF.'
      })
    }
    if (unclosedBlockComment) {
      warnings.push({
        code: 'MALFORMED_SQL_UNCLOSED_COMMENT',
        message: 'SQL script contains an unclosed /* ... */ block comment.'
      })
    }
    if (unclosedDollarQuote) {
      warnings.push({
        code: 'MALFORMED_SQL_UNCLOSED_DOLLAR_QUOTE',
        message: 'SQL script contains an unclosed dollar-quoted string block.'
      })
    }
    if (beginDepth > 0) {
      warnings.push({
        code: 'MALFORMED_SQL_UNBALANCED_BLOCK',
        message: 'SQL script contains unbalanced BEGIN/END block depth.'
      })
    }

    for (const stmt of statements) {
      const rawStmt = text.slice(stmt.start, stmt.end).trim()
      if (rawStmt.length === 0) continue
      const range = lineIdx.getLineRange(stmt.start, stmt.end)
      const classified = classifySqlStatement(rawStmt)

      // Pure comment-only trailing chunk -> paragraph comment block
      const withoutComments = rawStmt
        .replace(/--[^\n]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim()
      if (withoutComments.length === 0) {
        blocks.push({
          type: 'paragraph',
          text: rawStmt,
          lineStart: range.lineStart,
          lineEnd: range.lineEnd,
          location: {
            lineStart: range.lineStart,
            lineEnd: range.lineEnd
          },
          metadata: {
            isComment: true,
            language: 'sql',
            symbolKind: 'comment',
            offsetStart: stmt.start,
            offsetEnd: stmt.end
          }
        })
        continue
      }

      const scopePath = classified.schemaName ? classified.schemaName : undefined
      const qualifiedName =
        classified.schemaName && classified.objectName
          ? `${classified.schemaName}.${classified.objectName}`
          : classified.objectName

      blocks.push({
        type: 'code',
        text: rawStmt,
        code: { code: rawStmt, language: 'sql' },
        lineStart: range.lineStart,
        lineEnd: range.lineEnd,
        location: {
          lineStart: range.lineStart,
          lineEnd: range.lineEnd,
          ...(classified.objectName ? { symbolName: classified.objectName } : {}),
          ...(classified.objectType
            ? { symbolKind: classified.objectType }
            : { symbolKind: classified.statementType.toLowerCase() }),
          ...(scopePath ? { scopePath } : {}),
          declarationLineStart: range.lineStart,
          declarationLineEnd: range.lineEnd
        },
        metadata: {
          language: 'sql',
          statementType: classified.statementType,
          offsetStart: stmt.start,
          offsetEnd: stmt.end,
          ...(classified.objectType ? { objectType: classified.objectType } : {}),
          ...(classified.objectName
            ? { objectName: classified.objectName, symbolName: classified.objectName }
            : {}),
          ...(classified.schemaName ? { schemaName: classified.schemaName } : {}),
          symbolKind: classified.objectType ?? classified.statementType.toLowerCase(),
          ...(scopePath ? { scopePath } : {}),
          ...(qualifiedName ? { qualifiedName } : {}),
          declarationLineStart: range.lineStart,
          declarationLineEnd: range.lineEnd
        }
      })
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        'The SQL script contains no extractable statements.'
      )
    }

    const hasWarnings = warnings.length > 0

    return {
      format: 'sql',
      text,
      blocks,
      metadata: {
        encoding,
        language: 'sql',
        statementCount: blocks.length
      },
      warnings,
      quality: {
        fidelity: hasWarnings ? 'medium' : 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: hasWarnings
      },
      extractor: this.metadata
    }
  }
}
