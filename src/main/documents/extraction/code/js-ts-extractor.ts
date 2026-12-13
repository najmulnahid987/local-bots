import ts from 'typescript'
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
} from '../structured/text-decoding'

type JsTsFormat = 'js' | 'jsx' | 'ts' | 'tsx'

function resolveTargetFormat(request: DocumentExtractionRequest): JsTsFormat {
  const fromHint = normalizeFormatExtension(request.formatHint ?? '')
  if (fromHint === 'js' || fromHint === 'jsx' || fromHint === 'ts' || fromHint === 'tsx') {
    return fromHint
  }
  const match = request.filenameHint?.match(/\.([a-zA-Z0-9_-]+)$/)
  const fromFile = normalizeFormatExtension(match?.[1] ?? '')
  if (fromFile === 'js' || fromFile === 'jsx' || fromFile === 'ts' || fromFile === 'tsx') {
    return fromFile
  }
  return 'ts'
}

function getScriptKind(format: JsTsFormat): ts.ScriptKind {
  switch (format) {
    case 'js':
      return ts.ScriptKind.JS
    case 'jsx':
      return ts.ScriptKind.JSX
    case 'tsx':
      return ts.ScriptKind.TSX
    case 'ts':
    default:
      return ts.ScriptKind.TS
  }
}

function getLanguageName(format: JsTsFormat): string {
  switch (format) {
    case 'js':
      return 'javascript'
    case 'jsx':
      return 'jsx'
    case 'tsx':
      return 'tsx'
    case 'ts':
    default:
      return 'typescript'
  }
}

/**
 * Static AST-based extractor for JavaScript, JSX, TypeScript, and TSX using
 * `ts.createSourceFile()` ONLY.
 *
 * Security & Safety Guarantees:
 * - Static syntax parsing only: NEVER creates a TypeScript Program, NEVER runs typechecking,
 *   NEVER imports user modules, NEVER executes or evaluates code or JSX.
 * - Preserves imports, exports, variables/arrow functions, functions, classes, methods,
 *   interfaces, type aliases, enums, leading JSDoc/comments, scopes, and declaration line ranges.
 * - Reports syntax diagnostics cleanly via `SYNTAX_PARSE_DIAGNOSTIC` warnings and preserves
 *   raw fallback source when AST statements cannot be recovered cleanly.
 */
export class JsTsExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'js-ts-extractor',
    name: 'Static AST JavaScript/TypeScript Extractor',
    version: '1.0.0',
    supportedFormats: ['js', 'jsx', 'ts', 'tsx'],
    supportedMimeTypes: [
      'text/javascript',
      'application/javascript',
      'text/jsx',
      'application/typescript',
      'text/tsx'
    ],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    const norm = normalizeFormatExtension(format)
    return norm === 'js' || norm === 'jsx' || norm === 'ts' || norm === 'tsx'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const activeFormat = resolveTargetFormat(request)
    const { text, encoding } = decodeTextDocumentBytes(
      request.bytes,
      activeFormat.toUpperCase(),
      context
    )
    const language = getLanguageName(activeFormat)
    const scriptKind = getScriptKind(activeFormat)
    const virtualFileName = `input.${activeFormat}`

    const sourceFile = ts.createSourceFile(
      virtualFileName,
      text,
      ts.ScriptTarget.Latest,
      true,
      scriptKind
    )
    checkExtractionAbort(context)

    const warnings: DocumentExtractionWarning[] = []
    const internalSf = sourceFile as unknown as {
      parseDiagnostics?: readonly ts.DiagnosticWithLocation[]
    }
    const parseDiagnostics = internalSf.parseDiagnostics ?? []

    if (parseDiagnostics.length > 0) {
      const sampleMsg = ts.flattenDiagnosticMessageText(parseDiagnostics[0].messageText, '\n')
      warnings.push({
        code: 'SYNTAX_PARSE_DIAGNOSTIC',
        message: `${activeFormat.toUpperCase()} syntax diagnostic(s) detected (${parseDiagnostics.length}): ${sampleMsg}. Best-effort declarations preserved without inventing missing symbols.`
      })
    }

    let hasJsxElements = false
    let nodeVisitCount = 0
    const detectJsx = (node: ts.Node, depth: number): void => {
      if (depth > STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH) return
      nodeVisitCount++
      if (nodeVisitCount > STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES) return
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
        hasJsxElements = true
        return
      }
      if (!hasJsxElements) {
        ts.forEachChild(node, (ch) => detectJsx(ch, depth + 1))
      }
    }
    detectJsx(sourceFile, 0)

    const blocks: ExtractedDocumentBlock[] = []
    const getLineNum = (pos: number): number =>
      sourceFile.getLineAndCharacterOfPosition(Math.max(0, Math.min(text.length, pos))).line + 1

    const emitNodeBlock = (
      node: ts.Node,
      symbolName: string | undefined,
      symbolKind: string,
      scopeParts: readonly string[],
      extraMeta?: Record<string, unknown>
    ): void => {
      const startOffset = node.getStart(sourceFile)
      const endOffset = node.getEnd()
      if (endOffset <= startOffset) return

      const declText = text.slice(startOffset, endOffset)
      if (declText.trim().length === 0) return

      const lineStart = getLineNum(startOffset)
      const lineEnd = getLineNum(Math.max(startOffset, endOffset - 1))
      const scopePath = scopeParts.length > 0 ? scopeParts.join('.') : undefined
      const qualifiedName = scopePath
        ? symbolName
          ? `${scopePath}.${symbolName}`
          : scopePath
        : symbolName

      // Emit leading comments if any exist in trivia before this node
      const commentRanges = ts.getLeadingCommentRanges(text, node.pos) ?? []
      for (const cr of commentRanges) {
        const cText = text.slice(cr.pos, cr.end).trim()
        if (cText.length === 0) continue
        const cStartLine = getLineNum(cr.pos)
        const cEndLine = getLineNum(Math.max(cr.pos, cr.end - 1))
        blocks.push({
          type: 'paragraph',
          text: cText,
          lineStart: cStartLine,
          lineEnd: cEndLine,
          location: {
            lineStart: cStartLine,
            lineEnd: cEndLine,
            ...(scopePath ? { scopePath } : {})
          },
          metadata: {
            isComment: true,
            symbolKind: cText.startsWith('/**') ? 'docstring' : 'comment',
            language,
            offsetStart: cr.pos,
            offsetEnd: cr.end,
            ...(scopePath ? { scopePath } : {})
          }
        })
      }

      blocks.push({
        type: 'code',
        text: declText,
        code: { code: declText, language },
        lineStart,
        lineEnd,
        location: {
          lineStart,
          lineEnd,
          ...(symbolName ? { symbolName } : {}),
          symbolKind,
          ...(scopePath ? { scopePath } : {}),
          declarationLineStart: lineStart,
          declarationLineEnd: lineEnd
        },
        metadata: {
          language,
          offsetStart: startOffset,
          offsetEnd: endOffset,
          ...(symbolName ? { symbolName } : {}),
          symbolKind,
          ...(scopePath ? { scopePath } : {}),
          ...(qualifiedName ? { qualifiedName } : {}),
          declarationLineStart: lineStart,
          declarationLineEnd: lineEnd,
          ...(symbolKind === 'import' ? { isImport: true } : {}),
          ...(extraMeta ?? {})
        }
      })
    }

    const processStatement = (
      stmt: ts.Statement,
      scopeParts: readonly string[],
      depth: number
    ): void => {
      if (depth > STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH) {
        warnings.push({
          code: 'CODE_NESTING_LIMIT_REACHED',
          message: `AST depth exceeded ${STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH}; truncated deeper nested symbol traversal.`
        })
        return
      }

      if (ts.isImportDeclaration(stmt)) {
        const modName = ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : undefined
        emitNodeBlock(stmt, modName, 'import', scopeParts)
        return
      }

      if (ts.isExportAssignment(stmt) || ts.isExportDeclaration(stmt)) {
        emitNodeBlock(stmt, undefined, 'export', scopeParts)
        return
      }

      if (ts.isFunctionDeclaration(stmt)) {
        const name = stmt.name?.text ?? 'anonymous'
        emitNodeBlock(stmt, name, 'function', scopeParts)
        return
      }

      if (ts.isClassDeclaration(stmt)) {
        const className = stmt.name?.text ?? 'AnonymousClass'
        const classStart = stmt.getStart(sourceFile)
        const classEnd = stmt.getEnd()
        const classLineStart = getLineNum(classStart)
        const classLineEnd = getLineNum(Math.max(classStart, classEnd - 1))

        // Extract class methods and properties as individual scoped blocks if non-trivial,
        // otherwise keep the compact class body together as one block.
        const classBody = text.slice(classStart, classEnd)
        const hasMultipleMembers = stmt.members.length > 1 && classBody.length > 600
        if (!hasMultipleMembers) {
          emitNodeBlock(stmt, className, 'class', scopeParts)
          return
        }

        // Emit class header + each member with full scopePath
        const openBraceIdx = classBody.indexOf('{')
        if (openBraceIdx > 0) {
          const headerText = `${classBody.slice(0, openBraceIdx + 1).trim()}`
          const headerEnd = classStart + openBraceIdx + 1
          blocks.push({
            type: 'code',
            text: headerText,
            code: { code: headerText, language },
            lineStart: classLineStart,
            lineEnd: getLineNum(headerEnd),
            location: {
              lineStart: classLineStart,
              lineEnd: classLineEnd,
              symbolName: className,
              symbolKind: 'class',
              scopePath: scopeParts.join('.') || undefined,
              declarationLineStart: classLineStart,
              declarationLineEnd: classLineEnd
            },
            metadata: {
              language,
              offsetStart: classStart,
              offsetEnd: headerEnd,
              symbolName: className,
              symbolKind: 'class',
              ...(scopeParts.length > 0 ? { scopePath: scopeParts.join('.') } : {}),
              qualifiedName:
                scopeParts.length > 0 ? `${scopeParts.join('.')}.${className}` : className,
              declarationLineStart: classLineStart,
              declarationLineEnd: classLineEnd
            }
          })
        }

        const nextScope = [...scopeParts, className]
        for (const member of stmt.members) {
          if (ts.isConstructorDeclaration(member)) {
            emitNodeBlock(member, 'constructor', 'constructor', nextScope)
          } else if (ts.isMethodDeclaration(member)) {
            const mName = member.name && ts.isIdentifier(member.name) ? member.name.text : 'method'
            emitNodeBlock(member, mName, 'method', nextScope)
          } else if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
            const aName =
              member.name && ts.isIdentifier(member.name) ? member.name.text : 'accessor'
            emitNodeBlock(member, aName, 'accessor', nextScope)
          } else if (ts.isPropertyDeclaration(member)) {
            const pName =
              member.name && ts.isIdentifier(member.name) ? member.name.text : 'property'
            emitNodeBlock(member, pName, 'property', nextScope)
          } else {
            emitNodeBlock(member, undefined, 'member', nextScope)
          }
        }
        return
      }

      if (ts.isInterfaceDeclaration(stmt)) {
        emitNodeBlock(stmt, stmt.name.text, 'interface', scopeParts)
        return
      }

      if (ts.isTypeAliasDeclaration(stmt)) {
        emitNodeBlock(stmt, stmt.name.text, 'type', scopeParts)
        return
      }

      if (ts.isEnumDeclaration(stmt)) {
        emitNodeBlock(stmt, stmt.name.text, 'enum', scopeParts)
        return
      }

      if (ts.isVariableStatement(stmt)) {
        const decl = stmt.declarationList.declarations[0]
        const symName = decl && ts.isIdentifier(decl.name) ? decl.name.text : undefined
        const init = decl?.initializer
        const kind =
          init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
            ? 'function'
            : 'variable'
        emitNodeBlock(stmt, symName, kind, scopeParts)
        return
      }

      if (ts.isModuleDeclaration(stmt) && stmt.body && ts.isModuleBlock(stmt.body)) {
        const modName = ts.isIdentifier(stmt.name) ? stmt.name.text : stmt.name.text
        const nextScope = [...scopeParts, modName]
        for (const inner of stmt.body.statements) {
          processStatement(inner, nextScope, depth + 1)
        }
        return
      }

      emitNodeBlock(stmt, undefined, 'statement', scopeParts)
    }

    for (let i = 0; i < sourceFile.statements.length; i++) {
      if (i % 100 === 0) checkExtractionAbort(context)
      processStatement(sourceFile.statements[i], ['module'], 0)
    }

    // Fallback when malformed file yielded 0 statements (e.g. truncated syntax or comments-only)
    if (blocks.length === 0) {
      const lineCount = text.split('\n').length
      blocks.push({
        type: 'code',
        text,
        code: { code: text, language },
        lineStart: 1,
        lineEnd: lineCount,
        location: {
          lineStart: 1,
          lineEnd: lineCount
        },
        metadata: {
          language,
          offsetStart: 0,
          offsetEnd: text.length,
          fallbackRawSource: true
        }
      })
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        `The ${activeFormat.toUpperCase()} file is empty.`
      )
    }

    return {
      format: activeFormat,
      text,
      blocks,
      metadata: {
        encoding,
        language,
        hasJsx: hasJsxElements,
        statementCount: sourceFile.statements.length,
        diagnosticCount: parseDiagnostics.length
      },
      warnings,
      quality: {
        fidelity: parseDiagnostics.length > 0 ? 'medium' : 'high',
        isLossy: false,
        isOcr: false,
        hasUnparsedElements: parseDiagnostics.length > 0
      },
      extractor: this.metadata
    }
  }
}
