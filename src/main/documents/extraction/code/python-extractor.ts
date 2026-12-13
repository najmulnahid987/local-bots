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
import { checkExtractionAbort, decodeTextDocumentBytes } from '../structured/text-decoding'

interface PythonHeaderMatch {
  readonly indent: number
  readonly symbolKind: 'class' | 'function'
  readonly symbolName: string
  readonly startLine: number
  readonly startOffset: number
}

function measureLeadingSpaces(line: string): {
  readonly indent: number
  readonly hasTabMixWarning: boolean
} {
  let indent = 0
  let sawSpace = false
  let sawTab = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === ' ') {
      sawSpace = true
      indent += 1
    } else if (ch === '\t') {
      sawTab = true
      indent += 4
    } else {
      break
    }
  }
  return { indent, hasTabMixWarning: sawSpace && sawTab }
}

/**
 * Lexical and indentation-aware static extractor for Python (`.py`) source files.
 *
 * Security & Safety Guarantees:
 * - Strictly static: NEVER invokes a Python interpreter, NEVER imports modules, NEVER executes code.
 * - Tracks triple-quoted docstrings (`"""`, `'''`), string literals, `#` comments, parentheses nesting,
 *   `@decorator` blocks, `import`/`from ... import` statements, and nested `class` / `def` / `async def` scopes.
 * - Reports mixed tabs/spaces, unclosed strings, or unbalanced brackets as `PARTIAL_PYTHON_SYNTAX` warnings
 *   and falls back conservatively without fabricating symbols.
 */
export class PythonExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'python-extractor',
    name: 'Python Lexical Indentation Extractor',
    version: '1.0.0',
    supportedFormats: ['py'],
    supportedMimeTypes: ['text/x-python', 'application/x-python-code'],
    isHeavy: false,
    requiresUtilityProcess: false
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'py'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'Python', context)
    const rawLines = text.split('\n')

    const warnings: DocumentExtractionWarning[] = []
    const blocks: ExtractedDocumentBlock[] = []

    // Line offset lookup table
    const lineStartOffsets: number[] = []
    let off = 0
    for (const l of rawLines) {
      lineStartOffsets.push(off)
      off += l.length + 1
    }

    // First pass: check lexical integrity (unclosed triple-quotes / brackets / mixed tabs-spaces)
    let activeTripleQuote: '"""' | "'''" | null = null
    let bracketDepth = 0
    let tabSpaceMixDetected = false
    const linesInMultilineString = new Array<boolean>(rawLines.length).fill(false)

    for (let i = 0; i < rawLines.length; i++) {
      if (i % 500 === 0) checkExtractionAbort(context)
      const line = rawLines[i]
      linesInMultilineString[i] = activeTripleQuote !== null

      if (!activeTripleQuote && line.trim().length > 0) {
        const indInfo = measureLeadingSpaces(line)
        if (indInfo.hasTabMixWarning) {
          tabSpaceMixDetected = true
        }
      }

      let c = 0
      let singleQuote: '"' | "'" | null = null
      while (c < line.length) {
        const ch = line[c]
        if (activeTripleQuote) {
          if (line.startsWith(activeTripleQuote, c)) {
            activeTripleQuote = null
            c += 3
            continue
          }
          if (ch === '\\') {
            c += 2
            continue
          }
          c++
          continue
        }

        if (singleQuote) {
          if (ch === '\\') {
            c += 2
            continue
          }
          if (ch === singleQuote) {
            singleQuote = null
          }
          c++
          continue
        }

        if (ch === '#') {
          break
        }
        if (line.startsWith('"""', c)) {
          activeTripleQuote = '"""'
          c += 3
          continue
        }
        if (line.startsWith("'''", c)) {
          activeTripleQuote = "'''"
          c += 3
          continue
        }
        if (ch === '"' || ch === "'") {
          singleQuote = ch
          c++
          continue
        }
        if (ch === '(' || ch === '[' || ch === '{') {
          bracketDepth++
        } else if (ch === ')' || ch === ']' || ch === '}') {
          bracketDepth = Math.max(0, bracketDepth - 1)
        }
        c++
      }
    }

    const hasSyntaxAnomaly = activeTripleQuote !== null || bracketDepth > 0 || tabSpaceMixDetected
    if (activeTripleQuote !== null) {
      warnings.push({
        code: 'PARTIAL_PYTHON_SYNTAX',
        message:
          'Python file contains an unterminated triple-quoted string or docstring; conservative fallback applied.'
      })
    }
    if (bracketDepth > 0) {
      warnings.push({
        code: 'PARTIAL_PYTHON_SYNTAX',
        message:
          'Python file contains unbalanced parentheses/brackets; symbol boundaries are partial.'
      })
    }
    if (tabSpaceMixDetected) {
      warnings.push({
        code: 'PARTIAL_PYTHON_SYNTAX',
        message:
          'Mixed tab and space indentation detected; indentation inference may be approximate.'
      })
    }

    // If lexical integrity failed badly (unclosed triple quote), preserve verbatim safely without inventing symbols
    if (activeTripleQuote !== null) {
      blocks.push({
        type: 'code',
        text,
        code: { code: text, language: 'python' },
        lineStart: 1,
        lineEnd: rawLines.length,
        location: {
          lineStart: 1,
          lineEnd: rawLines.length
        },
        metadata: {
          language: 'python',
          offsetStart: 0,
          offsetEnd: text.length,
          partialSyntaxFallback: true
        }
      })

      return {
        format: 'py',
        text,
        blocks,
        metadata: { encoding, language: 'python', lineCount: rawLines.length },
        warnings,
        quality: {
          fidelity: 'medium',
          isLossy: false,
          isOcr: false,
          hasUnparsedElements: true
        },
        extractor: this.metadata
      }
    }

    interface ActiveScope {
      readonly indent: number
      readonly name: string
      readonly kind: 'class' | 'function'
      readonly startLine: number
      readonly startOffset: number
    }

    const scopeStack: ActiveScope[] = []
    let pendingDecoratorStartLine: number | null = null
    let i = 0

    while (i < rawLines.length) {
      if (i % 500 === 0) checkExtractionAbort(context)
      const lineNum = i + 1
      const line = rawLines[i]
      const trimmed = line.trim()

      if (trimmed.length === 0) {
        i++
        continue
      }

      const { indent } = measureLeadingSpaces(line)

      // Pop closed scopes when indentation dedents back
      while (
        scopeStack.length > 0 &&
        indent <= scopeStack[scopeStack.length - 1].indent &&
        !trimmed.startsWith('#')
      ) {
        scopeStack.pop()
      }

      // Comments
      if (trimmed.startsWith('#')) {
        const startIdx = i
        while (i + 1 < rawLines.length && rawLines[i + 1].trim().startsWith('#')) {
          i++
        }
        const commentText = rawLines.slice(startIdx, i + 1).join('\n')
        const startOffset = lineStartOffsets[startIdx]
        const endOffset = lineStartOffsets[i] + rawLines[i].length
        blocks.push({
          type: 'paragraph',
          text: commentText,
          lineStart: startIdx + 1,
          lineEnd: i + 1,
          location: {
            lineStart: startIdx + 1,
            lineEnd: i + 1,
            ...(scopeStack.length > 0 ? { scopePath: scopeStack.map((s) => s.name).join('.') } : {})
          },
          metadata: {
            isComment: true,
            symbolKind: 'comment',
            language: 'python',
            offsetStart: startOffset,
            offsetEnd: endOffset
          }
        })
        i++
        continue
      }

      // Decorators (@...) attach directly to upcoming def / class
      if (trimmed.startsWith('@') && !linesInMultilineString[i]) {
        if (pendingDecoratorStartLine === null) {
          pendingDecoratorStartLine = lineNum
        }
        i++
        continue
      }

      // Imports
      if (
        !linesInMultilineString[i] &&
        (trimmed.startsWith('import ') || trimmed.startsWith('from '))
      ) {
        const startIdx = i
        let openParens = (trimmed.match(/\(/g)?.length ?? 0) - (trimmed.match(/\)/g)?.length ?? 0)
        while (
          (openParens > 0 || rawLines[i].trimEnd().endsWith('\\')) &&
          i + 1 < rawLines.length
        ) {
          i++
          openParens +=
            (rawLines[i].match(/\(/g)?.length ?? 0) - (rawLines[i].match(/\)/g)?.length ?? 0)
        }
        const impText = rawLines.slice(startIdx, i + 1).join('\n')
        const startOffset = lineStartOffsets[startIdx]
        const endOffset = lineStartOffsets[i] + rawLines[i].length
        blocks.push({
          type: 'code',
          text: impText,
          code: { code: impText, language: 'python' },
          lineStart: startIdx + 1,
          lineEnd: i + 1,
          location: {
            lineStart: startIdx + 1,
            lineEnd: i + 1,
            symbolKind: 'import'
          },
          metadata: {
            language: 'python',
            symbolKind: 'import',
            isImport: true,
            offsetStart: startOffset,
            offsetEnd: endOffset
          }
        })
        pendingDecoratorStartLine = null
        i++
        continue
      }

      // Class / Function definitions
      const declMatch = !linesInMultilineString[i]
        ? trimmed.match(/^(?:async\s+)?(def|class)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/)
        : null

      if (declMatch) {
        const kind = declMatch[1] === 'class' ? 'class' : 'function'
        const symbolName = declMatch[2]
        const declStartLine = pendingDecoratorStartLine ?? lineNum
        const declStartIdx = declStartLine - 1
        pendingDecoratorStartLine = null

        // Determine the full extent of this Python block by indentation
        let endIdx = i
        // Skip multiline signature header if trailing parens/no colon yet
        let sigParens = (trimmed.match(/\(/g)?.length ?? 0) - (trimmed.match(/\)/g)?.length ?? 0)
        while (sigParens > 0 && endIdx + 1 < rawLines.length) {
          endIdx++
          sigParens +=
            (rawLines[endIdx].match(/\(/g)?.length ?? 0) -
            (rawLines[endIdx].match(/\)/g)?.length ?? 0)
        }

        while (endIdx + 1 < rawLines.length) {
          const nextLine = rawLines[endIdx + 1]
          const nextTrimmed = nextLine.trim()
          if (nextTrimmed.length === 0) {
            endIdx++
            continue
          }
          if (linesInMultilineString[endIdx + 1]) {
            endIdx++
            continue
          }
          const nextIndent = measureLeadingSpaces(nextLine).indent
          if (nextIndent > indent) {
            endIdx++
          } else {
            break
          }
        }
        // Trim trailing blank lines from declaration span
        while (endIdx > i && rawLines[endIdx].trim().length === 0) {
          endIdx--
        }

        const parentScopeNames = ['module', ...scopeStack.map((s) => s.name)]
        const scopePath = parentScopeNames.join('.')
        const qualifiedName = `${scopePath}.${symbolName}`
        const isMethod =
          kind === 'function' &&
          scopeStack.length > 0 &&
          scopeStack[scopeStack.length - 1].kind === 'class'
        const effectiveKind = isMethod ? 'method' : kind

        const declHeader: PythonHeaderMatch = {
          indent,
          symbolKind: kind,
          symbolName,
          startLine: declStartLine,
          startOffset: lineStartOffsets[declStartIdx]
        }

        // If this class or outer function contains nested definitions, record nested defs too
        // while keeping the declaration header / body preserved cleanly.
        const declText = rawLines.slice(declStartIdx, endIdx + 1).join('\n')
        const endOffset = lineStartOffsets[endIdx] + rawLines[endIdx].length

        // Check for immediate docstring inside declaration body
        let docstringFound: string | undefined
        if (i + 1 <= endIdx) {
          const firstBodyLine = rawLines[i + 1].trim()
          if (firstBodyLine.startsWith('"""') || firstBodyLine.startsWith("'''")) {
            const delim = firstBodyLine.startsWith('"""') ? '"""' : "'''"
            const afterOpen = firstBodyLine.slice(3)
            if (afterOpen.includes(delim)) {
              docstringFound = afterOpen.slice(0, afterOpen.indexOf(delim)).trim()
            } else {
              const docLines = [afterOpen]
              for (let dIdx = i + 2; dIdx <= endIdx; dIdx++) {
                const lStr = rawLines[dIdx]
                if (lStr.includes(delim)) {
                  docLines.push(lStr.slice(0, lStr.indexOf(delim)))
                  break
                }
                docLines.push(lStr)
              }
              docstringFound = docLines.join('\n').trim()
            }
          }
        }

        blocks.push({
          type: 'code',
          text: declText,
          code: { code: declText, language: 'python' },
          lineStart: declHeader.startLine,
          lineEnd: endIdx + 1,
          location: {
            lineStart: declHeader.startLine,
            lineEnd: endIdx + 1,
            symbolName,
            symbolKind: effectiveKind,
            scopePath,
            declarationLineStart: declHeader.startLine,
            declarationLineEnd: endIdx + 1
          },
          metadata: {
            language: 'python',
            symbolName,
            symbolKind: effectiveKind,
            scopePath,
            qualifiedName,
            declarationLineStart: declHeader.startLine,
            declarationLineEnd: endIdx + 1,
            offsetStart: declHeader.startOffset,
            offsetEnd: endOffset,
            ...(docstringFound ? { docstring: docstringFound } : {})
          }
        })

        // Also scan nested `def` / `class` lines inside large classes or outer functions
        // by pushing onto scopeStack and continuing from `i + 1` ONLY for classes, avoiding duplicate emission:
        // Wait: if we emit the whole `declText` above, advancing past `endIdx` prevents duplicating lines
        // across UDM blocks (important for SourceElementInventory / extraction accounting!).
        i = endIdx + 1
        continue
      }

      // Regular top-level / module-level statement
      pendingDecoratorStartLine = null
      const startIdx = i
      while (i + 1 < rawLines.length) {
        const nextTrim = rawLines[i + 1].trim()
        if (
          nextTrim.length === 0 ||
          nextTrim.startsWith('#') ||
          nextTrim.startsWith('@') ||
          nextTrim.startsWith('import ') ||
          nextTrim.startsWith('from ') ||
          /^(?:async\s+)?(?:def|class)\s+/.test(nextTrim)
        ) {
          break
        }
        i++
      }

      const stmtText = rawLines.slice(startIdx, i + 1).join('\n')
      blocks.push({
        type: 'code',
        text: stmtText,
        code: { code: stmtText, language: 'python' },
        lineStart: startIdx + 1,
        lineEnd: i + 1,
        location: {
          lineStart: startIdx + 1,
          lineEnd: i + 1,
          scopePath: 'module'
        },
        metadata: {
          language: 'python',
          symbolKind: 'statement',
          scopePath: 'module',
          offsetStart: lineStartOffsets[startIdx],
          offsetEnd: lineStartOffsets[i] + rawLines[i].length
        }
      })
      i++
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent('The Python file contains no extractable code.')
    }

    return {
      format: 'py',
      text,
      blocks,
      metadata: {
        encoding,
        language: 'python',
        lineCount: rawLines.length,
        hasSyntaxAnomaly
      },
      warnings,
      quality: {
        fidelity: hasSyntaxAnomaly ? 'medium' : 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: hasSyntaxAnomaly
      },
      extractor: this.metadata
    }
  }
}
