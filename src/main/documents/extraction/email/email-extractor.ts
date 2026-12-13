import PostalMime, { type Address, type Email } from 'postal-mime'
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
import { checkExtractionAbort, STRUCTURED_EXTRACTION_LIMITS } from '../structured/text-decoding'
import { HtmlExtractor } from '../html/html-extractor'

function formatAddressList(addrs: readonly Address[] | Address | undefined): string | undefined {
  if (!addrs) return undefined
  const list = Array.isArray(addrs) ? addrs : [addrs]
  const formatted: string[] = []
  for (const addr of list) {
    if ('address' in addr && addr.address) {
      formatted.push(addr.name ? `${addr.name} <${addr.address}>` : addr.address)
    } else if ('group' in addr && Array.isArray(addr.group)) {
      const members = addr.group
        .map((m) => (m.name ? `${m.name} <${m.address}>` : m.address))
        .filter(Boolean)
      formatted.push(`${addr.name}: ${members.join(', ')}`)
    }
  }
  return formatted.length > 0 ? formatted.join(', ') : undefined
}

function measureAttachmentBytes(content: ArrayBuffer | Uint8Array | string): number {
  if (typeof content === 'string') return Buffer.byteLength(content, 'utf-8')
  if (content instanceof Uint8Array) return content.byteLength
  return content.byteLength
}

/**
 * MIME-aware EML email extractor powered by `PostalMime` and Orbit's inert `HtmlExtractor`.
 *
 * Security & Integrity Guarantees:
 * 1. Bounded MIME parsing: caps nesting depth (`10`), MIME part count (`100`), inline RFC822 depth (`2`),
 *    header size (`2 MiB`), and attachment size (`20 MiB`).
 * 2. Envelope preservation: Decodes RFC 5322 & RFC 2047 headers (`From`, `To`, `Cc`, `Bcc`,
 *    `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References`) into searchable header blocks & metadata.
 * 3. Safe MIME bodies: Keeps `text/plain` and inertly parsed `text/html` MIME parts cleanly tagged
 *    with `mimePartId` and `mimeContentType`.
 * 4. Attachment safety: Extracts filename/MIME metadata cleanly and excludes raw binary payloads
 *    from body text with explicit `ATTACHMENT_PAYLOAD_EXCLUDED` warnings.
 */
export class EmailExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'email-extractor',
    name: 'MIME-Aware EML Email Extractor',
    version: '1.0.0',
    supportedFormats: ['eml'],
    supportedMimeTypes: ['message/rfc822', 'application/eml'],
    isHeavy: true,
    requiresUtilityProcess: true
  }

  public supports(format: string): boolean {
    return format.trim().toLowerCase().replace(/^\.+/, '') === 'eml'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext
  ): Promise<DocumentExtractionResult> {
    if (
      !request.bytes ||
      !(request.bytes instanceof Uint8Array || Buffer.isBuffer(request.bytes))
    ) {
      throw DocumentErrors.extractionMalformedInput(
        'Email extractor expected Uint8Array or Buffer input.'
      )
    }

    checkExtractionAbort(context)

    const maxInputBytes = context?.limits?.maxInputSizeBytes
    if (maxInputBytes !== undefined && request.bytes.byteLength > maxInputBytes) {
      throw DocumentErrors.fileTooLarge(maxInputBytes)
    }
    if (request.bytes.byteLength === 0) {
      throw DocumentErrors.extractionEmptyContent('The EML file is empty (0 bytes).')
    }

    const rawTextProbe = Buffer.from(request.bytes).toString('utf-8')
    if (rawTextProbe.trim().length === 0) {
      throw DocumentErrors.extractionEmptyContent('The EML file contains only whitespace.')
    }

    let parsedEmail: Email
    try {
      const parser = new PostalMime({
        rfc822Attachments: true,
        attachmentEncoding: 'arraybuffer',
        maxNestingDepth: STRUCTURED_EXTRACTION_LIMITS.MAX_EMAIL_MIME_DEPTH,
        maxPartCount: STRUCTURED_EXTRACTION_LIMITS.MAX_EMAIL_MIME_PARTS,
        maxRfc822NestingDepth: 2,
        maxHeadersSize: 2 * 1024 * 1024,
        maxForwardedAddresses: 500
      })
      parsedEmail = await parser.parse(request.bytes)
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : ''
      if (code === 'EMAXNESTINGDEPTH' || code === 'EMAXPARTCOUNT' || code === 'EMAXHEADERSIZE') {
        throw DocumentErrors.extractionMalformedInput(
          `EML MIME complexity limit exceeded (${code}): ${err instanceof Error ? err.message : String(err)}`
        )
      }
      throw DocumentErrors.extractionMalformedInput(
        `Failed to parse EML MIME structure: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    checkExtractionAbort(context)

    const warnings: DocumentExtractionWarning[] = []
    const blocks: ExtractedDocumentBlock[] = []

    const fromStr = formatAddressList(parsedEmail.from)
    const toStr = formatAddressList(parsedEmail.to)
    const ccStr = formatAddressList(parsedEmail.cc)
    const bccStr = formatAddressList(parsedEmail.bcc)
    const subjectStr = parsedEmail.subject?.trim() || undefined
    const dateStr = parsedEmail.date?.trim() || undefined
    const messageIdStr = parsedEmail.messageId?.trim() || undefined
    const inReplyToStr = parsedEmail.inReplyTo?.trim() || undefined
    const referencesStr = parsedEmail.references?.trim() || undefined

    // Validate minimum EML structural signals (if neither standard headers nor text/html/attachments exist)
    if (
      parsedEmail.headers.length === 0 &&
      !parsedEmail.text &&
      !parsedEmail.html &&
      parsedEmail.attachments.length === 0
    ) {
      throw DocumentErrors.extractionMalformedInput(
        'Malformed EML file: no RFC 5322 headers, body parts, or attachments were recognized.'
      )
    }

    const envelopeLines: string[] = []
    if (fromStr) envelopeLines.push(`From: ${fromStr}`)
    if (toStr) envelopeLines.push(`To: ${toStr}`)
    if (ccStr) envelopeLines.push(`Cc: ${ccStr}`)
    if (bccStr) envelopeLines.push(`Bcc: ${bccStr}`)
    if (subjectStr) envelopeLines.push(`Subject: ${subjectStr}`)
    if (dateStr) envelopeLines.push(`Date: ${dateStr}`)
    if (messageIdStr) envelopeLines.push(`Message-ID: ${messageIdStr}`)
    if (inReplyToStr) envelopeLines.push(`In-Reply-To: ${inReplyToStr}`)
    if (referencesStr) envelopeLines.push(`References: ${referencesStr}`)

    const envelopeMeta: Record<string, unknown> = {
      isEmailHeader: true,
      ...(subjectStr ? { emailSubject: subjectStr } : {}),
      ...(fromStr ? { emailFrom: fromStr } : {}),
      ...(toStr ? { emailTo: toStr } : {}),
      ...(ccStr ? { emailCc: ccStr } : {}),
      ...(dateStr ? { emailDate: dateStr } : {}),
      ...(messageIdStr ? { emailMessageId: messageIdStr } : {})
    }

    if (envelopeLines.length > 0) {
      blocks.push({
        type: 'paragraph',
        text: envelopeLines.join('\n'),
        location: {
          mimePartId: 'headers',
          emailHeaderField: subjectStr ? 'Subject' : (parsedEmail.headers[0]?.originalKey ?? 'From')
        },
        metadata: envelopeMeta
      })
    }

    // Plain-text body MIME part
    if (parsedEmail.text && parsedEmail.text.trim().length > 0) {
      const normalizedPlain = parsedEmail.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
      blocks.push({
        type: 'paragraph',
        text: normalizedPlain,
        location: {
          mimePartId: '1.1',
          mimeContentType: 'text/plain'
        },
        metadata: {
          mimePartId: '1.1',
          mimeContentType: 'text/plain',
          ...(subjectStr ? { emailSubject: subjectStr } : {}),
          ...(fromStr ? { emailFrom: fromStr } : {})
        }
      })
    }

    // HTML body MIME part — parsed inertly via HtmlExtractor (never renders or runs scripts)
    if (parsedEmail.html && parsedEmail.html.trim().length > 0) {
      const htmlExtracted = HtmlExtractor.extractFromHtmlText(parsedEmail.html, this.metadata, {
        context,
        allowEmptyFallback: true
      })
      for (const w of htmlExtracted.warnings) {
        warnings.push(w)
      }
      for (const hb of htmlExtracted.blocks) {
        blocks.push({
          ...hb,
          location: {
            ...(hb.location ?? {}),
            mimePartId: '1.2',
            mimeContentType: 'text/html'
          },
          metadata: {
            ...(hb.metadata ?? {}),
            mimePartId: '1.2',
            mimeContentType: 'text/html',
            ...(subjectStr ? { emailSubject: subjectStr } : {}),
            ...(fromStr ? { emailFrom: fromStr } : {})
          }
        })
      }
    }

    // Attachments: preserve textual attachment metadata; NEVER index binary attachment payloads as body text
    const attachmentSummaries: Array<{
      readonly filename: string
      readonly mimeType: string
      readonly disposition: string | null
      readonly sizeBytes: number
    }> = []

    let excludedBinaryCount = 0
    for (let idx = 0; idx < parsedEmail.attachments.length; idx++) {
      const att = parsedEmail.attachments[idx]
      const filename = (att.filename || `attachment-${idx + 1}`).trim()
      const sizeBytes = measureAttachmentBytes(att.content)
      const mimePartId = `att-${idx + 1}`

      if (att.rfc822DepthExceeded) {
        warnings.push({
          code: 'EMAIL_RECURSION_LIMIT_REACHED',
          message: `Nested RFC822 email attachment '${filename}' exceeded inline recursion depth and was summarized as attachment metadata only.`
        })
      }

      if (sizeBytes > STRUCTURED_EXTRACTION_LIMITS.MAX_EMAIL_ATTACHMENT_BYTES) {
        warnings.push({
          code: 'EMAIL_ATTACHMENT_LIMIT_EXCEEDED',
          message: `Attachment '${filename}' (${sizeBytes} bytes) exceeded maximum attachment limit (${STRUCTURED_EXTRACTION_LIMITS.MAX_EMAIL_ATTACHMENT_BYTES} bytes).`
        })
      }

      attachmentSummaries.push({
        filename,
        mimeType: att.mimeType,
        disposition: att.disposition,
        sizeBytes
      })

      const sizeKb = Math.max(1, Math.round(sizeBytes / 1024))
      const summaryText = `Attachment: ${filename} (${att.mimeType}, ${sizeKb} KB${att.disposition ? `, ${att.disposition}` : ''})`
      excludedBinaryCount++

      blocks.push({
        type: 'image_reference',
        text: summaryText,
        imageReference: {
          elementType: att.mimeType.startsWith('image/') ? 'image' : 'unknown',
          altText: filename,
          caption: summaryText,
          extractionStatus: 'partial',
          warning: 'Attachment binary payload excluded; metadata preserved.'
        },
        location: {
          mimePartId,
          mimeContentType: att.mimeType
        },
        metadata: {
          attachmentName: filename,
          mimePartId,
          mimeContentType: att.mimeType,
          attachmentSizeBytes: sizeBytes,
          isBinary: false // Textual metadata line only (never raw binary bytes)
        }
      })
    }

    if (excludedBinaryCount > 0) {
      warnings.push({
        code: 'ATTACHMENT_PAYLOAD_EXCLUDED',
        message: `Excluded ${excludedBinaryCount} attachment binary payload(s) while preserving filename and MIME metadata.`
      })
    }

    if (blocks.length === 0) {
      throw DocumentErrors.extractionEmptyContent(
        'The EML email contains no extractable headers, body content, or attachment metadata.'
      )
    }

    const fullText = blocks.map((b) => b.text).join('\n\n')

    return {
      format: 'eml',
      text: fullText,
      blocks,
      metadata: {
        emailSubject: subjectStr,
        emailFrom: fromStr,
        emailTo: toStr,
        emailCc: ccStr,
        emailDate: dateStr,
        emailMessageId: messageIdStr,
        headerCount: parsedEmail.headers.length,
        hasPlainTextBody: Boolean(parsedEmail.text?.trim()),
        hasHtmlBody: Boolean(parsedEmail.html?.trim()),
        attachments: attachmentSummaries
      },
      warnings,
      quality: {
        fidelity: warnings.length > 0 ? 'medium' : 'high',
        isLossy: excludedBinaryCount > 0,
        isOcr: false,
        hasUnparsedElements: excludedBinaryCount > 0 || warnings.length > 0
      },
      extractor: this.metadata
    }
  }
}
