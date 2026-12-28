import * as path from 'node:path'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { randomUUID } from 'node:crypto'
import { ensureSecureDirectorySync, isPathContainedInDirectory } from '../../../platform'

export interface OcrJobDirectory {
  readonly jobId: string
  readonly dirPath: string
  readonly getPageImagePath: (pageNumber: number) => string
  readonly getPageTsvBasePath: (pageNumber: number) => string
  readonly getPageTsvPath: (pageNumber: number) => string
  readonly cleanup: () => Promise<void>
}

function assertValidPageNumber(pageNumber: number): void {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new Error(`Invalid OCR page number: ${String(pageNumber)}`)
  }
}

/**
 * Manages isolated, bounded temporary directories for OCR raster images and TSV outputs.
 *
 * Invariants:
 * 1. Directory path strictly contained within canonicalized application temp root
 *    (handles macOS `/tmp` -> `/private/tmp` and `/var` -> `/private/var` symlinks safely).
 * 2. Uses cryptographic randomUUID for job identification; never interpolates user filenames.
 * 3. Enforces restrictive POSIX permissions (`0o700`) and atomic recursive deletion on cleanup.
 */
export class OcrTempStorageManager {
  private readonly baseTempDir: string

  constructor(customBaseDir?: string) {
    if (customBaseDir) {
      this.baseTempDir = path.resolve(customBaseDir)
    } else {
      // Default to os.tmpdir()/local-first-ai-workspace-ocr
      this.baseTempDir = path.resolve(os.tmpdir(), 'local-first-ai-workspace-ocr')
    }
  }

  /**
   * Creates an isolated job temporary directory with canonical containment validation.
   */
  public async createJobDirectory(): Promise<OcrJobDirectory> {
    const jobId = randomUUID()

    // Ensure base directory exists with restrictive permissions on POSIX
    ensureSecureDirectorySync(this.baseTempDir)

    // Canonicalize base first so macOS symlinked temp roots (/tmp -> /private/tmp, /var -> /private/var)
    // share the same canonical prefix as job directory path.
    const canonicalBase = fs.realpathSync(this.baseTempDir)
    const dirPath = path.resolve(canonicalBase, jobId)

    if (!isPathContainedInDirectory(canonicalBase, dirPath)) {
      throw new Error('Directory traversal attempt detected in OCR temporary storage allocation.')
    }

    ensureSecureDirectorySync(dirPath)

    const getPageImagePath = (pageNumber: number): string => {
      assertValidPageNumber(pageNumber)
      return path.join(dirPath, `page_${pageNumber}.png`)
    }

    const getPageTsvBasePath = (pageNumber: number): string => {
      assertValidPageNumber(pageNumber)
      // Tesseract automatically appends .tsv to output base
      return path.join(dirPath, `page_${pageNumber}_out`)
    }

    const getPageTsvPath = (pageNumber: number): string => {
      assertValidPageNumber(pageNumber)
      return path.join(dirPath, `page_${pageNumber}_out.tsv`)
    }

    const cleanup = async (): Promise<void> => {
      try {
        if (fs.existsSync(dirPath)) {
          fs.rmSync(dirPath, { recursive: true, force: true })
        }
      } catch {
        // Non-blocking cleanup failure
      }
    }

    return {
      jobId,
      dirPath,
      getPageImagePath,
      getPageTsvBasePath,
      getPageTsvPath,
      cleanup
    }
  }
}
