import { DOMParser } from '@xmldom/xmldom'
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
  STRUCTURED_EXTRACTION_LIMITS
} from './text-decoding'

const PREDEFINED_XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos'])

function findCustomEntityReference(xml: string): string | undefined {
  // Strip CDATA sections cleanly before checking entity references
  const withoutCdata = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
  const entityRegex = /&([a-zA-Z_][\w.-]*);/g
  let match: RegExpExecArray | null
  while ((match = entityRegex.exec(withoutCdata)) !== null) {
    if (!PREDEFINED_XML_ENTITIES.has(match[1])) {
      return match[1]
    }
  }
  return undefined
}

function getElementLine(el: Element): number | undefined {
  const withLoc = el as unknown as { lineNumber?: number }
  return typeof withLoc.lineNumber === 'number' && withLoc.lineNumber >= 1
    ? withLoc.lineNumber
    : undefined
}

/**
 * Security-hardened XML extractor built on `@xmldom/xmldom` with `locator: {}`.
 *
 * Security & Integrity Guarantees:
 * 1. DTD / XXE / Billion Laughs protection: Rejects `<!DOCTYPE`, `<!ENTITY`, `document.doctype`,
 *    and custom non-predefined entity references before and after DOM construction.
 * 2. Bounded traversal: Enforces strict `MAX_AST_DEPTH` (64) and `MAX_DOM_NODES` (100,000).
 * 3. Preserves element hierarchy, attributes, namespaces (`xmlNamespace`), `xmlTag`, `xpath`, and line numbers.
 */
export class XmlExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'xml-extractor',
    name: 'Hardened XML DOM Extractor',
    version: '1.0.0',
    supportedFormats: ['xml'],
    supportedMimeTypes: ['application/xml', 'text/xml'],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'xml'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'XML', context)

    // Pre-parse XXE / DTD / Entity-expansion rejection gate
    if (/<!DOCTYPE\b/i.test(text)) {
      throw DocumentErrors.extractionMalformedInput(
        'XML security policy violation: DTD declarations (<!DOCTYPE) are forbidden to prevent XXE and entity expansion attacks.'
      )
    }
    if (/<!ENTITY\b/i.test(text)) {
      throw DocumentErrors.extractionMalformedInput(
        'XML security policy violation: ENTITY declarations (<!ENTITY) are forbidden to prevent entity expansion (billion-laughs) attacks.'
      )
    }
    const customEntity = findCustomEntityReference(text)
    if (customEntity) {
      throw DocumentErrors.extractionMalformedInput(
        `XML security policy violation: non-predefined entity reference '&${customEntity};' is rejected.`
      )
    }

    const warnings: DocumentExtractionWarning[] = []
    const parserErrors: string[] = []
    let fatalErrorMsg: string | undefined

    const parser = new DOMParser({
      locator: {},
      errorHandler: {
        warning: (msg: string) => {
          warnings.push({ code: 'XML_PARSER_WARNING', message: String(msg).trim() })
        },
        error: (msg: string) => {
          parserErrors.push(String(msg).trim())
        },
        fatalError: (msg: string) => {
          fatalErrorMsg = String(msg).trim()
        }
      }
    })

    let dom: Document
    try {
      dom = parser.parseFromString(text, 'text/xml')
    } catch (err: unknown) {
      throw DocumentErrors.extractionMalformedInput(
        `XML parsing failed: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    if (fatalErrorMsg) {
      throw DocumentErrors.extractionMalformedInput(`Malformed XML: ${fatalErrorMsg}`)
    }
    if (dom.doctype) {
      throw DocumentErrors.extractionMalformedInput(
        'XML security policy violation: DOM DocumentType node detected and rejected.'
      )
    }
    if (!dom.documentElement) {
      throw DocumentErrors.extractionMalformedInput('Malformed XML: document has no root element.')
    }
    if (parserErrors.length > 0) {
      throw DocumentErrors.extractionMalformedInput(`Malformed XML: ${parserErrors[0]}`)
    }

    const blocks: ExtractedDocumentBlock[] = []
    let nodeCount = 0

    const formatElementSnippet = (el: Element): string => {
      const attrs: string[] = []
      if (el.attributes) {
        for (let i = 0; i < el.attributes.length; i++) {
          const a = el.attributes.item(i)
          if (a) attrs.push(`${a.name}="${a.value}"`)
        }
      }
      const openTag = attrs.length > 0 ? `<${el.tagName} ${attrs.join(' ')}>` : `<${el.tagName}>`
      const directTexts: string[] = []
      for (let i = 0; i < el.childNodes.length; i++) {
        const c = el.childNodes.item(i)
        if (c && (c.nodeType === 3 || c.nodeType === 4)) {
          const t = (c.nodeValue ?? '').trim()
          if (t.length > 0) directTexts.push(t)
        }
      }
      if (directTexts.length > 0) {
        return `${openTag}${directTexts.join(' ')}</${el.tagName}>`
      }
      return attrs.length > 0 ? `<${el.tagName} ${attrs.join(' ')}/>` : `<${el.tagName}/>`
    }

    const walkElement = (
      el: Element,
      parentXpath: string,
      indexAmongSiblings: number,
      depth: number
    ): void => {
      if (depth > STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH) {
        throw DocumentErrors.extractionMalformedInput(
          `XML nesting depth exceeded safety bound (${STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH}).`
        )
      }
      nodeCount++
      if (nodeCount > STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES) {
        throw DocumentErrors.extractionMalformedInput(
          `XML node count exceeded safety bound (${STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES}).`
        )
      }
      if (nodeCount % 500 === 0) {
        checkExtractionAbort(context)
      }

      const xpath = `${parentXpath}/${el.tagName}[${indexAmongSiblings}]`
      const xmlTag = el.tagName
      const xmlNamespace =
        el.namespaceURI && el.namespaceURI.length > 0 ? el.namespaceURI : undefined
      const lineNumber = getElementLine(el)

      const attrsRecord: Record<string, string> = {}
      if (el.attributes) {
        for (let i = 0; i < el.attributes.length; i++) {
          const a = el.attributes.item(i)
          if (a) attrsRecord[a.name] = a.value
        }
      }

      const childElements: Element[] = []
      let hasDirectText = false
      for (let i = 0; i < el.childNodes.length; i++) {
        const ch = el.childNodes.item(i)
        if (!ch) continue
        if (ch.nodeType === 1) {
          childElements.push(ch as Element)
        } else if (
          (ch.nodeType === 3 || ch.nodeType === 4) &&
          (ch.nodeValue ?? '').trim().length > 0
        ) {
          hasDirectText = true
        } else if (ch.nodeType === 5) {
          throw DocumentErrors.extractionMalformedInput(
            `XML security policy violation: EntityReference node '${ch.nodeName}' is forbidden.`
          )
        }
      }

      if (hasDirectText || Object.keys(attrsRecord).length > 0 || childElements.length === 0) {
        const snippet = formatElementSnippet(el)
        blocks.push({
          type: 'code',
          text: snippet,
          code: { code: snippet, language: 'xml' },
          ...(lineNumber !== undefined ? { lineStart: lineNumber, lineEnd: lineNumber } : {}),
          location: {
            ...(lineNumber !== undefined ? { lineStart: lineNumber, lineEnd: lineNumber } : {}),
            xpath,
            xmlTag,
            ...(xmlNamespace ? { xmlNamespace } : {})
          },
          metadata: {
            xpath,
            xmlTag,
            ...(xmlNamespace ? { xmlNamespace } : {}),
            ...(Object.keys(attrsRecord).length > 0 ? { attributes: attrsRecord } : {})
          }
        })
      }

      const siblingCounts = new Map<string, number>()
      for (const child of childElements) {
        const nextCount = (siblingCounts.get(child.tagName) ?? 0) + 1
        siblingCounts.set(child.tagName, nextCount)
        walkElement(child, xpath, nextCount, depth + 1)
      }
    }

    walkElement(dom.documentElement, '', 1, 0)

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent('The XML document contains no extractable nodes.')
    }

    return {
      format: 'xml',
      text,
      blocks,
      metadata: {
        encoding,
        rootTag: dom.documentElement.tagName,
        nodeCount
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
