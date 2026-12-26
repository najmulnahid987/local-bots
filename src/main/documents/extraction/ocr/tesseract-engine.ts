import * as childProcess from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { formatExecutableName, getPlatformCapabilities } from '../../../platform'
import { DiagnosticSanitizer } from '../../../services/diagnostic-sanitizer'
import { DocumentErrors } from '../../document-errors'
import {
  resolveOcrRuntime,
  toOcrRuntimeError,
  TRUSTED_LINUX_TESSERACT_PATHS,
  TRUSTED_LINUX_TESSDATA_PATHS,
  type OcrRuntimeResolution
} from './ocr-runtime-resolver'
import type { OcrEngineConfig } from './ocr-types'
import { OCR_DEFAULTS } from './ocr-types'
import { terminateProcessTree } from './process-tree-terminator'

export interface ResolveOcrResourceOptions {
  readonly resourcesPath?: string
  readonly baseDir?: string
  readonly existsSync?: (targetPath: string) => boolean
  readonly platform?: NodeJS.Platform
  readonly arch?: NodeJS.Architecture
}

function getEffectiveResourcesPath(explicitResourcesPath?: string): string | undefined {
  const candidate =
    explicitResourcesPath !== undefined
      ? explicitResourcesPath
      : (process.resourcesPath ?? process.env['ORBIT_RESOURCES_PATH'])
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return path.resolve(candidate)
  }
  return undefined
}

function sanitizeChildStderr(rawStderr: string): string {
  const redactedPaths = rawStderr
    .replace(/(?:[A-Za-z]:\\|\/(?:Users|home|tmp|var|private|opt|etc|app)\/)[^\s"'<>]+/g, '[path]')
    .trim()
  return DiagnosticSanitizer.sanitize(redactedPaths).slice(0, 300)
}

function removePartialOutputQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true })
    }
  } catch {
    // Best-effort cleanup of incomplete TSV output
  }
}

export interface OcrExecutionResult {
  readonly tsvContent: string
  readonly executionTimeMs: number
}

export interface IOcrEngine {
  readonly isAvailable: boolean
  readonly version: string
  executeOcr(
    imagePath: string,
    outputBasePath: string,
    config: OcrEngineConfig,
    signal?: AbortSignal
  ): Promise<OcrExecutionResult>
}

/**
 * Real Native Tesseract 5.x CLI wrapper executing inside the isolated utilityProcess/worker context.
 *
 * Security & Reliability Guarantees:
 * - Zero shell execution (`shell: false`, strict argument array)
 * - Cross-platform runtime discovery across win32-x64, darwin-arm64, and linux-x64
 * - Explicit TESSDATA_PREFIX pointing to verified English/Bengali traineddata
 * - Deterministic timeout and cancellation with cross-platform process-tree termination
 */
export class NativeTesseractEngine implements IOcrEngine {
  private readonly explicitExecutablePath?: string
  private readonly explicitTessdataPath?: string
  private readonly defaultExecutablePath: string
  private readonly defaultTessdataPath: string
  public readonly version = '5.5.3'

  constructor(executablePath?: string, tessdataPath?: string) {
    this.explicitExecutablePath = executablePath
    this.explicitTessdataPath = tessdataPath
    this.defaultExecutablePath = executablePath ?? NativeTesseractEngine.resolveBundledExecutable()
    this.defaultTessdataPath = tessdataPath ?? NativeTesseractEngine.resolveBundledTessdata()
  }

  public get isAvailable(): boolean {
    const resolution = this.resolveRuntime()
    return resolution.available
  }

  /**
   * Resolves the current platform's OCR runtime status, including executable,
   * tessdata directory, and optional language-pack availability.
   */
  public resolveRuntime(language?: string): OcrRuntimeResolution {
    return resolveOcrRuntime({
      executablePathOverride: this.explicitExecutablePath,
      tessdataPathOverride: this.explicitTessdataPath,
      language
    })
  }

  /**
   * Resolves the platform-appropriate Tesseract executable path from packaged resources,
   * trusted Linux system packages, or module-relative development paths without depending on `process.cwd()`.
   */
  public static resolveBundledExecutable(options: ResolveOcrResourceOptions = {}): string {
    const existsSyncFn = options.existsSync ?? fs.existsSync
    const baseDir = options.baseDir ?? __dirname
    const resourcesPath = getEffectiveResourcesPath(options.resourcesPath)
    const capabilities = getPlatformCapabilities(options.platform, options.arch)
    const exeName = formatExecutableName('tesseract', capabilities.platform)
    const candidates: string[] = []

    if (capabilities.isMacOS) {
      if (resourcesPath) {
        candidates.push(
          path.resolve(resourcesPath, 'bin/tesseract/darwin-arm64', exeName),
          path.resolve(resourcesPath, 'bin/tesseract', exeName),
          path.resolve(
            resourcesPath,
            'app.asar.unpacked/resources/bin/tesseract/darwin-arm64',
            exeName
          )
        )
      }
      candidates.push(
        path.resolve(baseDir, '../../../../../resources/bin/tesseract/darwin-arm64', exeName),
        path.resolve(baseDir, '../../../../../resources/bin/tesseract', exeName),
        path.resolve(baseDir, '../../resources/bin/tesseract/darwin-arm64', exeName),
        path.resolve(baseDir, '../../../resources/bin/tesseract/darwin-arm64', exeName)
      )
    } else if (capabilities.isLinux) {
      candidates.push(...TRUSTED_LINUX_TESSERACT_PATHS)
      if (resourcesPath) {
        candidates.push(
          path.resolve(resourcesPath, 'bin/tesseract/linux-x64', exeName),
          path.resolve(resourcesPath, 'bin/tesseract', exeName)
        )
      }
      candidates.push(
        path.resolve(baseDir, '../../../../../resources/bin/tesseract/linux-x64', exeName)
      )
    } else {
      if (resourcesPath) {
        candidates.push(
          path.resolve(resourcesPath, 'bin/tesseract', exeName),
          path.resolve(resourcesPath, 'app.asar.unpacked/resources/bin/tesseract', exeName)
        )
      }
      candidates.push(
        path.resolve(baseDir, '../../../../../resources/bin/tesseract', exeName),
        path.resolve(baseDir, '../../resources/bin/tesseract', exeName),
        path.resolve(baseDir, '../../../resources/bin/tesseract', exeName)
      )
    }

    for (const candidate of candidates) {
      if (existsSyncFn(candidate)) {
        return candidate
      }
    }

    if (capabilities.isLinux) {
      return TRUSTED_LINUX_TESSERACT_PATHS[0]
    }

    if (capabilities.isMacOS) {
      return resourcesPath
        ? path.resolve(resourcesPath, 'bin/tesseract/darwin-arm64', exeName)
        : path.resolve(baseDir, '../../../../../resources/bin/tesseract/darwin-arm64', exeName)
    }

    return resourcesPath
      ? path.resolve(resourcesPath, 'bin/tesseract', exeName)
      : path.resolve(baseDir, '../../../../../resources/bin/tesseract', exeName)
  }

  /**
   * Resolves the tessdata directory path from packaged resources, module-relative development
   * paths, or standard Linux distro locations without depending on `process.cwd()`.
   */
  public static resolveBundledTessdata(options: ResolveOcrResourceOptions = {}): string {
    const existsSyncFn = options.existsSync ?? fs.existsSync
    const baseDir = options.baseDir ?? __dirname
    const resourcesPath = getEffectiveResourcesPath(options.resourcesPath)
    const capabilities = getPlatformCapabilities(options.platform, options.arch)
    const candidates: string[] = []

    if (resourcesPath) {
      candidates.push(
        path.resolve(resourcesPath, 'tessdata'),
        path.resolve(resourcesPath, 'app.asar.unpacked/resources/tessdata')
      )
    }

    candidates.push(
      path.resolve(baseDir, '../../../../../resources/tessdata'),
      path.resolve(baseDir, '../../resources/tessdata'),
      path.resolve(baseDir, '../../../resources/tessdata')
    )

    if (capabilities.isLinux) {
      candidates.push(...TRUSTED_LINUX_TESSDATA_PATHS)
    }

    for (const candidate of candidates) {
      if (existsSyncFn(candidate)) {
        return candidate
      }
    }

    return resourcesPath
      ? path.resolve(resourcesPath, 'tessdata')
      : path.resolve(baseDir, '../../../../../resources/tessdata')
  }

  /**
   * Executes native Tesseract OCR on a rendered image, producing TSV output.
   */
  public async executeOcr(
    imagePath: string,
    outputBasePath: string,
    config: OcrEngineConfig,
    signal?: AbortSignal
  ): Promise<OcrExecutionResult> {
    const language = config.language ?? OCR_DEFAULTS.LANGUAGE
    const timeoutMs = config.perPageTimeoutMs ?? OCR_DEFAULTS.PER_PAGE_TIMEOUT_MS
    const psm = config.pageSegmentationMode ?? 1 // 1 = Automatic page segmentation with OSD

    const exeOverride = config.executablePath ?? this.explicitExecutablePath
    const tessdataOverride = config.tessdataPath ?? this.explicitTessdataPath

    // Preserve direct explicit-override compatibility while enforcing full cross-platform checks
    const resolution = resolveOcrRuntime({
      executablePathOverride: exeOverride ?? this.defaultExecutablePath,
      tessdataPathOverride: tessdataOverride ?? this.defaultTessdataPath,
      language
    })

    if (resolution.status === 'missing_executable') {
      throw DocumentErrors.extractionOcrEngineUnavailable(
        {
          status: resolution.status,
          target: resolution.target,
          remediation: resolution.remediation
        },
        `Native Tesseract OCR executable is missing or unavailable. Verify that bundled OCR resources are present.${resolution.remediation ? ` ${resolution.remediation}` : ''}`
      )
    }

    if (
      resolution.status === 'not_executable' ||
      resolution.status === 'unsupported_target' ||
      resolution.status === 'missing_tessdata' ||
      resolution.status === 'missing_language_pack'
    ) {
      throw toOcrRuntimeError(resolution, language)
    }

    const exePath = resolution.executablePath!
    const tessdataPath = resolution.tessdataPath!

    if (!fs.existsSync(imagePath)) {
      throw DocumentErrors.extractionFailed(
        'OCR input page image could not be accessed for processing.'
      )
    }

    if (signal?.aborted) {
      throw DocumentErrors.extractionCancelled()
    }

    const capabilities = getPlatformCapabilities()
    const tsvExpectedPath = `${outputBasePath}.tsv`
    const startTime = Date.now()

    return new Promise<OcrExecutionResult>((resolve, reject) => {
      let child: childProcess.ChildProcess | null = null
      let timer: ReturnType<typeof setTimeout> | null = null
      let abortListener: (() => void) | null = null
      let isSettled = false

      const safeCleanup = async (killChild = false): Promise<void> => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        if (signal && abortListener) {
          signal.removeEventListener('abort', abortListener)
          abortListener = null
        }
        if (child && killChild) {
          const pid = child.pid
          child.removeAllListeners()
          child = null
          await terminateProcessTree(pid)
        }
      }

      const safeReject = async (err: unknown, shouldKill = true): Promise<void> => {
        if (isSettled) return
        isSettled = true
        await safeCleanup(shouldKill)
        removePartialOutputQuietly(tsvExpectedPath)
        reject(err)
      }

      const safeResolve = async (res: OcrExecutionResult): Promise<void> => {
        if (isSettled) return
        isSettled = true
        await safeCleanup(false)
        resolve(res)
      }

      // Timeout guard
      timer = setTimeout(async () => {
        await safeReject(DocumentErrors.extractionOcrTimeout(timeoutMs))
      }, timeoutMs)

      // Cancellation guard
      if (signal) {
        abortListener = async () => {
          await safeReject(DocumentErrors.extractionCancelled())
        }
        signal.addEventListener('abort', abortListener, { once: true })
      }

      const args = [imagePath, outputBasePath, '-l', language, '--psm', String(psm), 'tsv']

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TESSDATA_PREFIX: tessdataPath
      }

      try {
        child = childProcess.spawn(exePath, args, {
          shell: false,
          windowsHide: true,
          detached: capabilities.usesPosixPermissions,
          env,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch (spawnErr) {
        const errno = (spawnErr as NodeJS.ErrnoException)?.code
        if (errno === 'ENOENT') {
          void safeReject(
            DocumentErrors.extractionOcrEngineUnavailable(
              { errno },
              'Native Tesseract OCR executable is missing or unavailable.'
            ),
            false
          )
        } else if (errno === 'EACCES') {
          void safeReject(
            DocumentErrors.extractionOcrEngineUnavailable(
              { errno },
              'Native Tesseract OCR executable could not be started due to missing execute permissions.'
            ),
            false
          )
        } else {
          void safeReject(
            DocumentErrors.extractionFailed(
              `Failed to spawn Tesseract OCR process: ${spawnErr instanceof Error ? spawnErr.message : String(spawnErr)}`
            ),
            false
          )
        }
        return
      }

      let stderrOutput = ''
      child.stderr?.on('data', (data: Buffer) => {
        stderrOutput += data.toString('utf8')
        if (stderrOutput.length > 100_000) {
          stderrOutput = stderrOutput.slice(0, 100_000) // bounded
        }
      })

      child.on('error', (err: Error) => {
        const errno = (err as NodeJS.ErrnoException)?.code
        if (errno === 'ENOENT') {
          void safeReject(
            DocumentErrors.extractionOcrEngineUnavailable(
              { errno },
              'Native Tesseract OCR executable is missing or unavailable.'
            ),
            false
          )
          return
        }
        if (errno === 'EACCES') {
          void safeReject(
            DocumentErrors.extractionOcrEngineUnavailable(
              { errno },
              'Native Tesseract OCR executable could not be executed due to permission restrictions.'
            ),
            false
          )
          return
        }
        void safeReject(
          DocumentErrors.extractionFailed(
            `Tesseract process error: ${DiagnosticSanitizer.sanitize(err.message)}`
          ),
          true
        )
      })

      child.on('exit', async (code: number | null) => {
        const executionTimeMs = Date.now() - startTime
        if (code !== 0) {
          const cleanStderr = sanitizeChildStderr(stderrOutput)
          if (stderrOutput.toLowerCase().includes('failed loading language')) {
            await safeReject(
              DocumentErrors.extractionOcrLanguageUnavailable(language, { stderr: cleanStderr }),
              false
            )
            return
          }
          await safeReject(
            DocumentErrors.extractionFailed(
              `Tesseract process failed with exit code ${code ?? 'null'}.${cleanStderr ? ` ${cleanStderr}` : ''}`
            ),
            false
          )
          return
        }

        try {
          if (!fs.existsSync(tsvExpectedPath)) {
            await safeReject(
              DocumentErrors.extractionFailed(
                'Tesseract process completed but TSV output file was not produced.'
              ),
              false
            )
            return
          }

          const tsvContent = fs.readFileSync(tsvExpectedPath, 'utf8')
          await safeResolve({
            tsvContent,
            executionTimeMs
          })
        } catch (readErr) {
          await safeReject(
            DocumentErrors.extractionFailed(
              `Failed to read OCR TSV output: ${readErr instanceof Error ? readErr.message : String(readErr)}`
            ),
            false
          )
        }
      })
    })
  }
}
