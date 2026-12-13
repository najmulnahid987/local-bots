import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  SUPPORTED_DOCUMENT_EXTENSIONS,
  DOCUMENT_FORMAT_MIME_TYPES,
  type SupportedDocumentExtension,
  type SupportedDocumentFormat,
  type SupportedDocumentMimeType,
  normalizeDocumentFormat,
  isSupportedDocumentExtension
} from '../../shared/knowledge-documents'
import { DocumentErrors } from './document-errors'
import { DocxArchiveValidator } from './extraction/docx/docx-archive-validator'
import { XlsxArchiveValidator } from './extraction/xlsx/xlsx-archive-validator'
import { PptxArchiveValidator } from './extraction/pptx/pptx-archive-validator'
import {
  type DocumentSettingsProvider,
  StaticDocumentSettingsProvider,
  type DocumentProcessingSettings
} from './document-settings'

/**
 * All accepted document file extensions (without leading dot, lowercase).
 */
export const SUPPORTED_EXTENSIONS = SUPPORTED_DOCUMENT_EXTENSIONS
export type SupportedExtension = SupportedDocumentExtension

/**
 * Canonical application-controlled MIME type mappings keyed by canonical format.
 */
export const SUPPORTED_MIME_TYPES = DOCUMENT_FORMAT_MIME_TYPES
export type SupportedMimeType = SupportedDocumentMimeType

const BINARY_CONTAINER_FORMATS = new Set<SupportedDocumentFormat>(['pdf', 'docx', 'xlsx', 'pptx'])

/**
 * File metadata captured during initial stat for TOCTOU verification.
 */
export interface SourceFileMetadata {
  readonly dev: number
  readonly ino: number
  readonly mtimeMs: number
  readonly size: number
}

/**
 * Strongly typed result emitted by DocumentFileValidator upon successful validation.
 */
export interface DocumentValidationResult {
  readonly originalFileName: string
  readonly extension: SupportedDocumentFormat
  readonly fileType: SupportedDocumentFormat
  readonly mimeType: SupportedMimeType
  readonly fileSizeBytes: number
  readonly contentHash: string
  readonly sourcePath: string
  readonly sourceMetadata: SourceFileMetadata
}

/**
 * Validates whether a character code represents a disallowed binary control character.
 * Disallowed: 0x00 (NUL), 0x01-0x08, 0x0B (VT), 0x0C (FF), 0x0E-0x1F (except optional 0x1B ESC for logs), 0x7F (DEL).
 * Allowed whitespace: 0x09 (TAB), 0x0A (LF), 0x0D (CR).
 */
export function isDisallowedControlCharacter(
  byte: number,
  options?: { readonly allowEscByte?: boolean }
): boolean {
  if (options?.allowEscByte && byte === 0x1b) return false
  if (byte === 0x00) return true
  if (byte >= 0x01 && byte <= 0x08) return true
  if (byte === 0x0b || byte === 0x0c) return true
  if (byte >= 0x0e && byte <= 0x1f) return true
  if (byte === 0x7f) return true
  return false
}

/**
 * Defensive validator for candidate knowledge document files.
 *
 * Enforces:
 * 1. Allowlisted Knowledge Base extensions only (27 extensions normalizing to 23 canonical formats) - case-insensitive.
 * 2. Regular filesystem objects only - rejects symlinks, directories, sockets, devices.
 * 3. File size limits - rejects 0-byte files and files exceeding document.maxFileSizeBytes.
 * 4. Magic byte & container validation - PDF signature and OOXML ZIP archive verification, plus anti-spoofing checks on text files.
 * 5. UTF-8 / UTF-16 BOM & control character validation (with controlled ESC handling exclusively for .log).
 * 6. Streaming SHA-256 calculation with concurrent byte-count integrity check and AbortSignal cancellation.
 */
export class DocumentFileValidator {
  private readonly settingsProvider: DocumentSettingsProvider

  constructor(settingsProvider?: DocumentSettingsProvider) {
    this.settingsProvider = settingsProvider ?? new StaticDocumentSettingsProvider()
  }

  /**
   * Returns current active document processing settings.
   */
  public getSettings(): DocumentProcessingSettings {
    return this.settingsProvider.getSettings()
  }

  /**
   * Validates a candidate source file against all defensive criteria.
   * Throws DocumentValidationError or DocumentError on any violation.
   */
  public async validate(
    sourcePath: string,
    signal?: AbortSignal
  ): Promise<DocumentValidationResult> {
    if (signal?.aborted) {
      throw DocumentErrors.importCancelled()
    }

    if (!sourcePath || typeof sourcePath !== 'string' || sourcePath.trim().length === 0) {
      throw DocumentErrors.fileNotFound()
    }

    const resolvedPath = path.resolve(sourcePath)
    const originalFileName = path.basename(resolvedPath)
    const rawExt = path.extname(originalFileName).toLowerCase()
    const rawExtNoDot = rawExt.startsWith('.') ? rawExt.slice(1) : ''

    // 1. Extension Allowlist Check & Alias Canonicalization
    if (!isSupportedDocumentExtension(rawExtNoDot)) {
      throw DocumentErrors.unsupportedFileType(rawExt || '(none)')
    }

    const extension = normalizeDocumentFormat(rawExtNoDot)
    if (!extension) {
      throw DocumentErrors.unsupportedFileType(rawExt || '(none)')
    }

    // 2. Filesystem Metadata & Symlink Check via lstat
    let stat: fs.Stats
    try {
      stat = await fs.promises.lstat(resolvedPath)
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code
      if (code === 'ENOENT') {
        throw DocumentErrors.fileNotFound()
      }
      throw DocumentErrors.fileNotFound()
    }

    if (signal?.aborted) {
      throw DocumentErrors.importCancelled()
    }

    if (stat.isSymbolicLink()) {
      throw DocumentErrors.symlinkNotAllowed()
    }

    if (!stat.isFile()) {
      throw DocumentErrors.invalidFileType()
    }

    // 3. File Size Checks
    if (stat.size === 0) {
      throw DocumentErrors.fileEmpty()
    }

    const settings = this.getSettings()
    if (stat.size > settings.maxFileSizeBytes) {
      throw DocumentErrors.fileTooLarge(settings.maxFileSizeBytes)
    }

    // 4. Format-Specific Signature & Content Validation
    if (extension === 'pdf') {
      await this.validatePdfHeader(resolvedPath)
    } else if (extension === 'docx') {
      await this.validateDocxArchive(resolvedPath)
    } else if (extension === 'xlsx') {
      await this.validateXlsxArchive(resolvedPath)
    } else if (extension === 'pptx') {
      await this.validatePptxArchive(resolvedPath)
    }

    // 5. Streaming Checksum Calculation & Content Integrity Check
    const { contentHash, bytesRead } = await this.streamAndValidateContent(
      resolvedPath,
      extension,
      stat.size,
      signal
    )

    if (bytesRead !== stat.size) {
      throw DocumentErrors.fileChangedDuringImport()
    }

    return {
      originalFileName,
      extension,
      fileType: extension,
      mimeType: SUPPORTED_MIME_TYPES[extension],
      fileSizeBytes: stat.size,
      contentHash,
      sourcePath: resolvedPath,
      sourceMetadata: {
        dev: stat.dev,
        ino: stat.ino,
        mtimeMs: stat.mtimeMs,
        size: stat.size
      }
    }
  }

  /**
   * Verifies the initial 5 bytes of a PDF file match the %PDF- signature.
   */
  private async validatePdfHeader(filePath: string): Promise<void> {
    let handle: fs.promises.FileHandle | null = null
    try {
      handle = await fs.promises.open(filePath, 'r')
      const buffer = Buffer.alloc(5)
      const { bytesRead } = await handle.read(buffer, 0, 5, 0)

      if (bytesRead < 5 || buffer.toString('ascii') !== '%PDF-') {
        throw DocumentErrors.invalidPdfSignature()
      }
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'INVALID_PDF_SIGNATURE') {
        throw err
      }
      throw DocumentErrors.invalidPdfSignature()
    } finally {
      if (handle) {
        await handle.close()
      }
    }
  }

  /**
   * Validates a candidate DOCX archive package against defensive preflight rules.
   */
  private async validateDocxArchive(filePath: string): Promise<void> {
    const buffer = await fs.promises.readFile(filePath)
    const settings = this.getSettings()
    DocxArchiveValidator.validate(buffer, {
      maxCompressedBytes: settings.maxFileSizeBytes
    })
  }

  /**
   * Validates a candidate XLSX archive package against defensive preflight rules.
   */
  private async validateXlsxArchive(filePath: string): Promise<void> {
    const buffer = await fs.promises.readFile(filePath)
    const settings = this.getSettings()
    XlsxArchiveValidator.validate(buffer, {
      maxCompressedBytes: settings.maxFileSizeBytes
    })
  }

  /**
   * Validates a candidate PPTX archive package against defensive preflight rules.
   */
  private async validatePptxArchive(filePath: string): Promise<void> {
    const buffer = await fs.promises.readFile(filePath)
    const settings = this.getSettings()
    PptxArchiveValidator.validate(buffer, {
      maxCompressedBytes: settings.maxFileSizeBytes
    })
  }

  /**
   * Streams file bytes to compute SHA-256 while simultaneously validating encoding and control bytes for text formats.
   */
  private async streamAndValidateContent(
    filePath: string,
    canonicalFormat: SupportedDocumentFormat,
    expectedSize: number,
    signal?: AbortSignal
  ): Promise<{ contentHash: string; bytesRead: number }> {
    const isText = !BINARY_CONTAINER_FORMATS.has(canonicalFormat)
    const allowEscByte = canonicalFormat === 'log'
    const hash = crypto.createHash('sha256')
    const utf8Decoder = isText ? new TextDecoder('utf-8', { fatal: true }) : null
    const utf16Decoder = isText ? new TextDecoder('utf-16le', { fatal: true }) : null

    let totalBytesRead = 0
    let isUtf16Le = false
    let isUtf16Be = false
    let checkedBomAndHeader = false
    let leftoverUtf16Byte: number | null = null
    let headerBytesBuffer: Buffer = Buffer.alloc(0)
    let checkedBinaryHeader = false

    const hasRejectedDecodedControlChars = (decodedText: string): boolean => {
      for (let i = 0; i < decodedText.length; i++) {
        const code = decodedText.charCodeAt(i)
        if (code === 0xfeff && i === 0) continue
        if (isDisallowedControlCharacter(code, { allowEscByte }) && code < 0x80) {
          return true
        }
      }
      return false
    }

    return new Promise((resolve, reject) => {
      let settled = false
      const readStream = fs.createReadStream(filePath)

      const abortHandler = (): void => {
        if (!settled) {
          settled = true
          readStream.destroy()
          reject(DocumentErrors.importCancelled())
        }
      }

      if (signal) {
        if (signal.aborted) {
          abortHandler()
          return
        }
        signal.addEventListener('abort', abortHandler, { once: true })
      }

      const cleanupSignal = (): void => {
        if (signal) {
          signal.removeEventListener('abort', abortHandler)
        }
      }

      readStream.on('data', (chunk: Buffer | string) => {
        if (settled) return
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytesRead += buffer.length

        // Fail fast if file expanded beyond expected size or max limit
        if (totalBytesRead > expectedSize) {
          settled = true
          cleanupSignal()
          readStream.destroy()
          reject(DocumentErrors.fileChangedDuringImport())
          return
        }

        // Accumulate initial header bytes for magic-byte anti-spoofing on textual formats
        if (isText && !checkedBinaryHeader) {
          headerBytesBuffer =
            headerBytesBuffer.length === 0 ? buffer : Buffer.concat([headerBytesBuffer, buffer])
          if (headerBytesBuffer.length >= 5 || totalBytesRead === expectedSize) {
            checkedBinaryHeader = true
            if (
              headerBytesBuffer.length >= 5 &&
              headerBytesBuffer.subarray(0, 5).toString('ascii') === '%PDF-'
            ) {
              settled = true
              cleanupSignal()
              readStream.destroy()
              reject(DocumentErrors.contentExtensionMismatch(canonicalFormat, 'pdf'))
              return
            }
            if (
              headerBytesBuffer.length >= 4 &&
              headerBytesBuffer[0] === 0x50 &&
              headerBytesBuffer[1] === 0x4b &&
              ((headerBytesBuffer[2] === 0x03 && headerBytesBuffer[3] === 0x04) ||
                (headerBytesBuffer[2] === 0x05 && headerBytesBuffer[3] === 0x06))
            ) {
              settled = true
              cleanupSignal()
              readStream.destroy()
              reject(DocumentErrors.contentExtensionMismatch(canonicalFormat, 'zip'))
              return
            }
          }
        }

        // BOM inspection on first chunk for textual formats
        if (isText && !checkedBomAndHeader) {
          checkedBomAndHeader = true
          if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
            isUtf16Le = true
          } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
            isUtf16Be = true
          }
        }

        // Validate UTF-16 BOM text content safely
        if (isText && (isUtf16Le || isUtf16Be) && utf16Decoder) {
          const isFirstChunk = totalBytesRead === buffer.length
          const slice = isFirstChunk ? buffer.subarray(2) : buffer
          const combined =
            leftoverUtf16Byte !== null
              ? Buffer.concat([Buffer.from([leftoverUtf16Byte]), slice])
              : slice
          const evenLen = combined.length - (combined.length % 2)
          leftoverUtf16Byte = combined.length % 2 === 1 ? combined[combined.length - 1] : null

          if (evenLen > 0) {
            let decodeSlice = combined.subarray(0, evenLen)
            if (isUtf16Be) {
              const swapped = Buffer.allocUnsafe(evenLen)
              for (let i = 0; i < evenLen; i += 2) {
                swapped[i] = decodeSlice[i + 1]
                swapped[i + 1] = decodeSlice[i]
              }
              decodeSlice = swapped
            }
            try {
              const decoded = utf16Decoder.decode(decodeSlice, { stream: true })
              if (hasRejectedDecodedControlChars(decoded)) {
                settled = true
                cleanupSignal()
                readStream.destroy()
                reject(DocumentErrors.invalidUtf8())
                return
              }
            } catch {
              settled = true
              cleanupSignal()
              readStream.destroy()
              reject(DocumentErrors.invalidUtf8())
              return
            }
          }
        }

        // Validate UTF-8 text content
        if (isText && !isUtf16Le && !isUtf16Be && utf8Decoder) {
          // Check for forbidden control characters in raw bytes (skip UTF-8 BOM 0xEF 0xBB 0xBF if at index 0)
          const startIdx =
            totalBytesRead === buffer.length &&
            buffer.length >= 3 &&
            buffer[0] === 0xef &&
            buffer[1] === 0xbb &&
            buffer[2] === 0xbf
              ? 3
              : 0
          for (let i = startIdx; i < buffer.length; i++) {
            if (isDisallowedControlCharacter(buffer[i], { allowEscByte })) {
              settled = true
              cleanupSignal()
              readStream.destroy()
              reject(DocumentErrors.invalidUtf8())
              return
            }
          }

          // Validate UTF-8 byte sequences
          try {
            utf8Decoder.decode(buffer, { stream: true })
          } catch {
            settled = true
            cleanupSignal()
            readStream.destroy()
            reject(DocumentErrors.invalidUtf8())
            return
          }
        }

        hash.update(buffer)
      })

      readStream.on('end', () => {
        if (settled) return
        cleanupSignal()

        if (isText && (isUtf16Le || isUtf16Be) && utf16Decoder) {
          if (leftoverUtf16Byte !== null) {
            settled = true
            reject(DocumentErrors.invalidUtf8())
            return
          }
          try {
            const flushed = utf16Decoder.decode()
            if (hasRejectedDecodedControlChars(flushed)) {
              settled = true
              reject(DocumentErrors.invalidUtf8())
              return
            }
          } catch {
            settled = true
            reject(DocumentErrors.invalidUtf8())
            return
          }
        }

        // Flush any remaining UTF-8 bytes at EOF
        if (isText && !isUtf16Le && !isUtf16Be && utf8Decoder) {
          try {
            utf8Decoder.decode()
          } catch {
            settled = true
            reject(DocumentErrors.invalidUtf8())
            return
          }
        }

        settled = true
        const contentHash = hash.digest('hex').toLowerCase()
        resolve({ contentHash, bytesRead: totalBytesRead })
      })

      readStream.on('error', (err) => {
        if (settled) return
        settled = true
        cleanupSignal()
        reject(err)
      })
    })
  }
}
