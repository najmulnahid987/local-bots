import { parse, type DefaultTreeAdapterTypes } from 'parse5'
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
  inspectHrefSafety,
  STRUCTURED_EXTRACTION_LIMITS
} from '../structured/text-decoding'

type HtmlNode = DefaultTreeAdapterTypes.ChildNode
type HtmlElement = DefaultTreeAdapterTypes.Element
type HtmlParentNode = DefaultTreeAdapterTypes.ParentNode

const EXCLUDED_EXECUTABLE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'applet'
])

const LANDMARK_ROLES = new Set(['main', 'article', 'section', 'nav', 'aside', 'header', 'footer'])
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

function isElement(node: HtmlNode): node is HtmlElement {
  return 'tagName' in node && typeof (node as HtmlElement).tagName === 'string'
}

function isTextNode(node: HtmlNode): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === '#text'
}

function getAttr(el: HtmlElement, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const attr of el.attrs) {
    if (attr.name.toLowerCase() === target) {
      return attr.value
    }
  }
  return undefined
}

function normalizeWhitespace(raw: string): string {
  return raw.replace(/[ \t\r\n\f]+/g, ' ').trim()
}

function extractLocation(el: HtmlElement): {
  readonly lineStart?: number
  readonly lineEnd?: number
} {
  const loc = el.sourceCodeLocation
  if (!loc) return {}
  return {
    ...(typeof loc.startLine === 'number' ? { lineStart: loc.startLine } : {}),
    ...(typeof loc.endLine === 'number' ? { lineEnd: loc.endLine } : {})
  }
}

/**
 * Safe, source-location-aware HTML extractor powered by WHATWG HTML5 parser `parse5`.
 *
 * Security & Integrity Guarantees:
 * 1. Inert parsing only: Never executes scripts, never fetches external assets, ignores `on*` event attributes.
 * 2. Excludes `<script>`, `<style>`, `<noscript>`, `<template>`, `<iframe>`, `<object>`, `<embed>` contents cleanly
 *    and records an explicit warning so exclusions are never silent.
 * 3. Neutralizes unsafe link URLs (`javascript:`, `vbscript:`, `data:`, `file:`) while keeping visible link text.
 * 4. Preserves heading hierarchy (`h1`–`h6`), landmark context (`semanticRole`), lists, tables, pre/code, and image alt text.
 */
export class HtmlExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'html-extractor',
    name: 'HTML5 Structured Document Extractor',
    version: '1.0.0',
    supportedFormats: ['html', 'htm'],
    supportedMimeTypes: ['text/html', 'application/xhtml+xml'],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    const normalized = normalizeFormatExtension(format)
    return normalized === 'html'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    const { text, encoding } = decodeTextDocumentBytes(request.bytes, 'HTML', context)
    return HtmlExtractor.extractFromHtmlText(text, this.metadata, {
      encoding,
      context
    })
  }

  /**
   * Reusable safe HTML extraction routine shared with EmailExtractor (`text/html` MIME parts).
   */
  public static extractFromHtmlText(
    htmlText: string,
    extractorMeta: ExtractorMetadata,
    options?: {
      readonly encoding?: string
      readonly context?: DocumentExtractionContext
      readonly allowEmptyFallback?: boolean
    }
  ): DocumentExtractionResult {
    checkExtractionAbort(options?.context)
    const documentAst = parse(htmlText, { sourceCodeLocationInfo: true })

    const blocks: ExtractedDocumentBlock[] = []
    const warnings: DocumentExtractionWarning[] = []
    const links: Array<{ readonly text: string; readonly href?: string; readonly safe: boolean }> =
      []
    const metaTags: Record<string, string> = {}
    const headingStack: Array<{ level: number; title: string }> = []

    let documentTitle: string | undefined
    let visitedNodes = 0
    let excludedExecutableCount = 0
    let unsafeUrlCount = 0
    let omittedImageCount = 0
    let complexityLimitHit = false

    const collectInlineText = (node: HtmlParentNode, preserveLineBreaks = false): string => {
      const parts: string[] = []

      const walkInline = (cur: HtmlNode, depth: number): void => {
        if (depth > STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH) {
          complexityLimitHit = true
          return
        }
        if (isTextNode(cur)) {
          parts.push(cur.value)
          return
        }
        if (!isElement(cur)) return

        const tag = cur.tagName.toLowerCase()
        if (EXCLUDED_EXECUTABLE_TAGS.has(tag)) {
          excludedExecutableCount++
          return
        }
        if (tag === 'br') {
          parts.push('\n')
          return
        }
        if (tag === 'img') {
          const alt = normalizeWhitespace(getAttr(cur, 'alt') ?? '')
          if (alt.length > 0) {
            parts.push(`[Image: ${alt}]`)
          } else {
            omittedImageCount++
          }
          return
        }
        if (tag === 'a') {
          const beforeLen = parts.length
          for (const ch of cur.childNodes) {
            walkInline(ch, depth + 1)
          }
          const linkText = normalizeWhitespace(parts.slice(beforeLen).join(''))
          const rawHref = getAttr(cur, 'href')
          if (rawHref !== undefined) {
            const safety = inspectHrefSafety(rawHref)
            if (!safety.safe) {
              unsafeUrlCount++
            }
            links.push({
              text: linkText || '[link]',
              href: safety.safe ? safety.normalizedHref : undefined,
              safe: safety.safe
            })
          }
          return
        }

        for (const ch of cur.childNodes) {
          walkInline(ch, depth + 1)
        }
      }

      for (const ch of node.childNodes) {
        walkInline(ch, 0)
      }

      const rawJoined = parts.join('')
      if (preserveLineBreaks) {
        return rawJoined.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      }
      return normalizeWhitespace(rawJoined)
    }

    const extractTableElement = (
      tableEl: HtmlElement,
      semanticRole?: string
    ): ExtractedDocumentBlock | null => {
      const headers: string[] = []
      const rows: string[][] = []
      let caption: string | undefined

      const collectRowsFromContainer = (container: HtmlElement, inThead: boolean): void => {
        for (const child of container.childNodes) {
          if (!isElement(child)) continue
          const cTag = child.tagName.toLowerCase()
          if (cTag === 'caption' && !caption) {
            const capText = collectInlineText(child)
            if (capText.length > 0) caption = capText
          } else if (cTag === 'thead') {
            collectRowsFromContainer(child, true)
          } else if (cTag === 'tbody' || cTag === 'tfoot') {
            collectRowsFromContainer(child, false)
          } else if (cTag === 'tr') {
            const rowCells: string[] = []
            let allTh = true
            for (const cellNode of child.childNodes) {
              if (!isElement(cellNode)) continue
              const cellTag = cellNode.tagName.toLowerCase()
              if (cellTag !== 'th' && cellTag !== 'td') continue
              if (cellTag !== 'th') allTh = false
              rowCells.push(collectInlineText(cellNode))
            }
            if (rowCells.length > 0) {
              if (
                (inThead || (allTh && headers.length === 0 && rows.length === 0)) &&
                headers.length === 0
              ) {
                headers.push(...rowCells)
              } else {
                rows.push(rowCells)
              }
            }
          }
        }
      }

      collectRowsFromContainer(tableEl, false)

      if (headers.length === 0 && rows.length === 0) {
        return null
      }

      const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 0)
      const normHeaders = headers.length > 0 ? headers : []
      const normRows = rows.map((r) =>
        r.length < colCount ? [...r, ...Array<string>(colCount - r.length).fill('')] : r
      )

      const tableLines: string[] = []
      if (normHeaders.length > 0) {
        tableLines.push(`| ${normHeaders.join(' | ')} |`)
        tableLines.push(`| ${normHeaders.map(() => '---').join(' | ')} |`)
      }
      for (const r of normRows) {
        tableLines.push(`| ${r.join(' | ')} |`)
      }

      const loc = extractLocation(tableEl)
      const htmlElementId = normalizeWhitespace(getAttr(tableEl, 'id') ?? '') || undefined

      return {
        type: 'table',
        text: tableLines.join('\n'),
        table: {
          headers: normHeaders,
          rows: normRows,
          ...(caption ? { caption } : {})
        },
        lineStart: loc.lineStart,
        lineEnd: loc.lineEnd,
        location: {
          ...loc,
          htmlTag: 'table',
          ...(htmlElementId ? { htmlElementId } : {}),
          ...(semanticRole ? { semanticRole } : {})
        },
        metadata: {
          ...(semanticRole ? { semanticRole } : {}),
          htmlTag: 'table',
          ...(htmlElementId ? { htmlElementId } : {}),
          headingContext:
            headingStack.length > 0 ? headingStack.map((h) => h.title).join(' > ') : undefined
        }
      }
    }

    const extractListElement = (
      listEl: HtmlElement,
      semanticRole?: string
    ): ExtractedDocumentBlock | null => {
      const ordered = listEl.tagName.toLowerCase() === 'ol'
      const items: string[] = []
      const itemDetails: Array<{
        readonly text: string
        readonly depth: number
        readonly itemNumber?: number
        readonly lineStart?: number
        readonly lineEnd?: number
      }> = []

      const walkList = (el: HtmlElement, depth: number, isOrd: boolean): void => {
        if (depth > 16) {
          complexityLimitHit = true
          return
        }
        let ordNum = 1
        for (const ch of el.childNodes) {
          if (!isElement(ch)) continue
          const cTag = ch.tagName.toLowerCase()
          if (cTag === 'li') {
            // Collect direct inline text excluding nested sub-lists
            const liParts: string[] = []
            const subLists: HtmlElement[] = []
            for (const liChild of ch.childNodes) {
              if (isElement(liChild)) {
                const subTag = liChild.tagName.toLowerCase()
                if (subTag === 'ul' || subTag === 'ol') {
                  subLists.push(liChild)
                  continue
                }
              }
              if (isTextNode(liChild)) {
                liParts.push(liChild.value)
              } else if (isElement(liChild)) {
                liParts.push(collectInlineText({ childNodes: [liChild] } as HtmlParentNode))
              }
            }
            const itemText = normalizeWhitespace(liParts.join(''))
            const itemLoc = extractLocation(ch)
            if (itemText.length > 0) {
              items.push(itemText)
              itemDetails.push({
                text: itemText,
                depth,
                ...(isOrd ? { itemNumber: ordNum++ } : {}),
                ...(itemLoc.lineStart !== undefined ? { lineStart: itemLoc.lineStart } : {}),
                ...(itemLoc.lineEnd !== undefined ? { lineEnd: itemLoc.lineEnd } : {})
              })
            }
            for (const sub of subLists) {
              walkList(sub, depth + 1, sub.tagName.toLowerCase() === 'ol')
            }
          }
        }
      }

      walkList(listEl, 0, ordered)
      if (items.length === 0) return null

      const formattedLines = itemDetails.map((d) => {
        const indent = '  '.repeat(d.depth)
        return `${indent}${d.itemNumber !== undefined ? `${d.itemNumber}.` : '-'} ${d.text}`
      })

      const loc = extractLocation(listEl)
      const htmlElementId = normalizeWhitespace(getAttr(listEl, 'id') ?? '') || undefined

      return {
        type: 'list',
        text: formattedLines.join('\n'),
        list: {
          items,
          ordered,
          itemDetails
        },
        lineStart: loc.lineStart,
        lineEnd: loc.lineEnd,
        location: {
          ...loc,
          htmlTag: ordered ? 'ol' : 'ul',
          ...(htmlElementId ? { htmlElementId } : {}),
          ...(semanticRole ? { semanticRole } : {})
        },
        metadata: {
          htmlTag: ordered ? 'ol' : 'ul',
          ...(htmlElementId ? { htmlElementId } : {}),
          ...(semanticRole ? { semanticRole } : {})
        }
      }
    }

    const walkDom = (
      node: HtmlNode | DefaultTreeAdapterTypes.Document,
      depth: number,
      activeRole?: string
    ): void => {
      if (visitedNodes >= STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES) {
        complexityLimitHit = true
        return
      }
      if (depth > STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH) {
        complexityLimitHit = true
        return
      }

      if (visitedNodes % 500 === 0) {
        checkExtractionAbort(options?.context)
      }

      if (!('tagName' in node)) {
        // Document / DocumentFragment
        if ('childNodes' in node && Array.isArray(node.childNodes)) {
          for (const ch of node.childNodes) {
            walkDom(ch, depth + 1, activeRole)
          }
        }
        return
      }

      visitedNodes++
      const el = node as HtmlElement
      const tag = el.tagName.toLowerCase()

      if (EXCLUDED_EXECUTABLE_TAGS.has(tag)) {
        excludedExecutableCount++
        return
      }

      if (tag === 'title') {
        const titleText = collectInlineText(el)
        if (titleText.length > 0 && !documentTitle) {
          documentTitle = titleText
        }
        return
      }

      if (tag === 'meta') {
        const name = normalizeWhitespace(getAttr(el, 'name') ?? getAttr(el, 'property') ?? '')
        const content = normalizeWhitespace(getAttr(el, 'content') ?? '')
        if (name && content) {
          metaTags[name.toLowerCase()] = content
        }
        return
      }

      const explicitAriaRole = normalizeWhitespace(getAttr(el, 'role') ?? '').toLowerCase()
      const nextRole = LANDMARK_ROLES.has(tag)
        ? tag
        : LANDMARK_ROLES.has(explicitAriaRole)
          ? explicitAriaRole
          : activeRole

      const loc = extractLocation(el)
      const htmlElementId = normalizeWhitespace(getAttr(el, 'id') ?? '') || undefined

      if (HEADING_TAGS.has(tag)) {
        const level = parseInt(tag[1], 10)
        const blockContainerTags = new Set([
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'p',
          'div',
          'section',
          'article',
          'main',
          'nav',
          'aside',
          'header',
          'footer',
          'ul',
          'ol',
          'table',
          'pre',
          'blockquote'
        ])
        const directInlineNodes = el.childNodes.filter(
          (ch) => !(isElement(ch) && blockContainerTags.has(ch.tagName.toLowerCase()))
        )
        const nestedBlockNodes = el.childNodes.filter(
          (ch) => isElement(ch) && blockContainerTags.has(ch.tagName.toLowerCase())
        )

        const text = collectInlineText({ childNodes: directInlineNodes } as HtmlParentNode)
        if (text.length > 0) {
          while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
            headingStack.pop()
          }
          headingStack.push({ level, title: text })
          blocks.push({
            type: 'heading',
            text,
            heading: {
              level,
              headingPath: headingStack.map((h) => h.title)
            },
            lineStart: loc.lineStart,
            lineEnd: loc.lineEnd,
            location: {
              ...loc,
              htmlTag: tag,
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            },
            metadata: {
              htmlTag: tag,
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            }
          })
        }
        for (const nested of nestedBlockNodes) {
          walkDom(nested, depth + 1, nextRole)
        }
        return
      }

      if (tag === 'pre') {
        // Look for child <code> language class e.g. language-ts
        let codeLang: string | undefined
        for (const ch of el.childNodes) {
          if (isElement(ch) && ch.tagName.toLowerCase() === 'code') {
            const cls = getAttr(ch, 'class') ?? ''
            const m = cls.match(/language-([a-zA-Z0-9_-]+)/i)
            if (m) codeLang = m[1].toLowerCase()
          }
        }
        const codeBody = collectInlineText(el, true).replace(/^\n+|\n+$/g, '')
        if (codeBody.trim().length > 0) {
          blocks.push({
            type: 'code',
            text: codeBody,
            code: {
              code: codeBody,
              ...(codeLang ? { language: codeLang } : {})
            },
            lineStart: loc.lineStart,
            lineEnd: loc.lineEnd,
            location: {
              ...loc,
              htmlTag: 'pre',
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            },
            metadata: {
              htmlTag: 'pre',
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            }
          })
        }
        return
      }

      if (tag === 'table') {
        const tbl = extractTableElement(el, nextRole)
        if (tbl) blocks.push(tbl)
        return
      }

      if (tag === 'ul' || tag === 'ol') {
        const list = extractListElement(el, nextRole)
        if (list) blocks.push(list)
        return
      }

      if (
        tag === 'p' ||
        tag === 'blockquote' ||
        tag === 'figcaption' ||
        tag === 'dd' ||
        tag === 'dt'
      ) {
        const text = collectInlineText(el)
        if (text.length > 0) {
          blocks.push({
            type: 'paragraph',
            text,
            ...(tag === 'blockquote' ? { isQuote: true } : {}),
            lineStart: loc.lineStart,
            lineEnd: loc.lineEnd,
            location: {
              ...loc,
              htmlTag: tag,
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            },
            metadata: {
              htmlTag: tag,
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            }
          })
        }
        return
      }

      if (tag === 'img') {
        const alt = normalizeWhitespace(getAttr(el, 'alt') ?? '')
        if (alt.length > 0) {
          blocks.push({
            type: 'image_reference',
            text: `[Image: ${alt}]`,
            imageReference: {
              elementType: 'image',
              altText: alt,
              extractionStatus: 'partial',
              warning: 'Image binary excluded; alt text preserved.'
            },
            lineStart: loc.lineStart,
            lineEnd: loc.lineEnd,
            location: {
              ...loc,
              htmlTag: 'img',
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            }
          })
        } else {
          omittedImageCount++
        }
        return
      }

      // Container tags: if it contains only direct text/inline nodes and NO block children, emit a paragraph
      const hasBlockChildren = el.childNodes.some(
        (ch) =>
          isElement(ch) &&
          [
            'h1',
            'h2',
            'h3',
            'h4',
            'h5',
            'h6',
            'p',
            'div',
            'section',
            'article',
            'main',
            'nav',
            'aside',
            'header',
            'footer',
            'ul',
            'ol',
            'table',
            'pre',
            'blockquote'
          ].includes(ch.tagName.toLowerCase())
      )

      if (!hasBlockChildren && !['html', 'head', 'body'].includes(tag)) {
        const inlineOnly = collectInlineText(el)
        if (inlineOnly.length > 0) {
          blocks.push({
            type: 'paragraph',
            text: inlineOnly,
            lineStart: loc.lineStart,
            lineEnd: loc.lineEnd,
            location: {
              ...loc,
              htmlTag: tag,
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            },
            metadata: {
              htmlTag: tag,
              ...(htmlElementId ? { htmlElementId } : {}),
              ...(nextRole ? { semanticRole: nextRole } : {})
            }
          })
          return
        }
      }

      for (const ch of el.childNodes) {
        walkDom(ch, depth + 1, nextRole)
      }
    }

    walkDom(documentAst, 0, undefined)

    if (excludedExecutableCount > 0) {
      warnings.push({
        code: 'EXCLUDED_EXECUTABLE_ELEMENTS',
        message: `Excluded ${excludedExecutableCount} non-searchable executable/style element(s) (<script>, <style>, etc.) from HTML extraction.`
      })
    }
    if (unsafeUrlCount > 0) {
      warnings.push({
        code: 'UNSAFE_URL_NEUTRALIZED',
        message: `Neutralized ${unsafeUrlCount} unsafe hyperlink scheme(s) (such as javascript:, data:, or vbscript:) while retaining link text.`
      })
    }
    if (omittedImageCount > 0) {
      warnings.push({
        code: 'UNSUPPORTED_EMBEDDED_IMAGE',
        message: `Omitted ${omittedImageCount} decorative or alt-free <img> element(s) without searchable text.`
      })
    }
    if (complexityLimitHit) {
      warnings.push({
        code: 'HTML_COMPLEXITY_LIMIT_REACHED',
        message: `HTML traversal reached complexity bounds (maxDepth=${STRUCTURED_EXTRACTION_LIMITS.MAX_AST_DEPTH}, maxNodes=${STRUCTURED_EXTRACTION_LIMITS.MAX_DOM_NODES}); extraction may be partial.`
      })
    }

    if (blocks.length === 0 && !options?.allowEmptyFallback) {
      throw DocumentErrors.extractionEmptyContent(
        'The HTML document contains no extractable non-script textual content.'
      )
    }

    const fullText = blocks.map((b) => b.text).join('\n\n')
    const hasLossyExclusions = omittedImageCount > 0 || complexityLimitHit
    const hasUnparsed = excludedExecutableCount > 0 || omittedImageCount > 0 || complexityLimitHit

    return {
      format: 'html',
      text: fullText,
      blocks,
      metadata: {
        encoding: options?.encoding ?? 'utf-8',
        ...(documentTitle ? { documentTitle, title: documentTitle } : {}),
        ...(Object.keys(metaTags).length > 0 ? { htmlMeta: metaTags } : {}),
        ...(links.length > 0 ? { links } : {}),
        excludedExecutableCount,
        unsafeUrlCount
      },
      warnings,
      quality: {
        fidelity: complexityLimitHit ? 'medium' : 'high',
        isLossy: hasLossyExclusions,
        isOcr: false,
        hasUnparsedElements: hasUnparsed
      },
      extractor: extractorMeta
    }
  }
}
