import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  formatExecutableName,
  getPlatformCapabilities,
  isPathContainedInDirectory,
  resolveResourcesBasePath,
  type PlatformTarget
} from '../../../platform'

export type SupportedPlatformTarget = PlatformTarget | 'unsupported'
import { DocumentErrors, type DocumentExtractionError } from '../../document-errors'
import type { OcrLanguage } from './ocr-types'

export type OcrRuntimeStatus =
  | 'ready'
  | 'unsupported_target'
  | 'missing_executable'
  | 'not_executable'
  | 'missing_tessdata'
  | 'missing_language_pack'

export interface OcrResolverFsAdapter {
  readonly existsSync: (targetPath: string) => boolean
  readonly statSync: (targetPath: string) => {
    isFile(): boolean
    isDirectory(): boolean
    size: number
  }
  readonly accessSync: (targetPath: string, mode?: number) => void
  readonly realpathSync: (targetPath: string) => string
}

export interface ResolveOcrRuntimeOptions {
  readonly platform?: NodeJS.Platform
  readonly arch?: NodeJS.Architecture
  readonly isPackaged?: boolean
  readonly resourcesPath?: string
  readonly baseDir?: string
  readonly appPath?: string
  readonly executablePathOverride?: string
  readonly tessdataPathOverride?: string
  readonly language?: OcrLanguage | string
  readonly linuxSystemExecutableCandidates?: readonly string[]
  readonly linuxSystemTessdataCandidates?: readonly string[]
  readonly fsAdapter?: Partial<OcrResolverFsAdapter>
}

export interface OcrRuntimeResolution {
  readonly status: OcrRuntimeStatus
  readonly available: boolean
  readonly target: SupportedPlatformTarget
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly mode: 'development' | 'packaged'
  readonly runtimeSource:
    'bundled-win32' | 'bundled-darwin-arm64' | 'system-linux' | 'override' | 'unsupported'
  readonly executablePath: string | null
  readonly executableDir: string | null
  readonly tessdataPath: string | null
  readonly missingLanguages: readonly string[]
  readonly checkedExecutablePaths: readonly string[]
  readonly checkedTessdataPaths: readonly string[]
  readonly message: string
  readonly remediation: string | null
}

/**
 * Trusted read-only system locations for distribution-managed Tesseract on Debian/Ubuntu Linux.
 * Orbit deliberately refuses to auto-discover binaries from PATH or writable workspace/temp directories.
 */
export const TRUSTED_LINUX_TESSERACT_PATHS: readonly string[] = [
  '/usr/bin/tesseract',
  '/usr/local/bin/tesseract'
]

/**
 * Trusted tessdata locations searched on Linux when bundled tessdata is absent or overridden.
 * Includes standard Debian 12 / Ubuntu 22.04+ / Ubuntu 24.04 package paths for `tesseract-ocr-eng`
 * and `tesseract-ocr-ben`.
 */
export const TRUSTED_LINUX_TESSDATA_PATHS: readonly string[] = [
  '/usr/share/tesseract-ocr/5/tessdata',
  '/usr/share/tesseract-ocr/4.00/tessdata',
  '/usr/share/tesseract-ocr/tessdata',
  '/usr/share/tessdata'
]

const DEFAULT_FS_ADAPTER: OcrResolverFsAdapter = {
  existsSync: (targetPath) => fs.existsSync(targetPath),
  statSync: (targetPath) => fs.statSync(targetPath),
  accessSync: (targetPath, mode) => fs.accessSync(targetPath, mode),
  realpathSync: (targetPath) => fs.realpathSync(targetPath)
}

function getFsAdapter(partial?: Partial<OcrResolverFsAdapter>): OcrResolverFsAdapter {
  if (!partial) {
    return DEFAULT_FS_ADAPTER
  }
  return {
    existsSync: partial.existsSync ?? DEFAULT_FS_ADAPTER.existsSync,
    statSync: partial.statSync ?? DEFAULT_FS_ADAPTER.statSync,
    accessSync: partial.accessSync ?? DEFAULT_FS_ADAPTER.accessSync,
    realpathSync: partial.realpathSync ?? DEFAULT_FS_ADAPTER.realpathSync
  }
}

export function parseOcrLanguageComponents(language: string): string[] {
  const parts = language
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && /^[a-zA-Z0-9_-]{2,16}$/.test(part))
  return [...new Set(parts)]
}

function safeResolveRealpath(fsAdapter: OcrResolverFsAdapter, targetPath: string): string {
  try {
    return fsAdapter.realpathSync(targetPath)
  } catch {
    return path.resolve(targetPath)
  }
}

function isRegularFile(fsAdapter: OcrResolverFsAdapter, targetPath: string): boolean {
  try {
    return fsAdapter.statSync(targetPath).isFile()
  } catch {
    return false
  }
}

function isDirectory(fsAdapter: OcrResolverFsAdapter, targetPath: string): boolean {
  try {
    return fsAdapter.statSync(targetPath).isDirectory()
  } catch {
    return false
  }
}

function checkExecutablePermissions(
  fsAdapter: OcrResolverFsAdapter,
  targetPath: string,
  usesPosixPermissions: boolean
): boolean {
  if (!isRegularFile(fsAdapter, targetPath)) {
    return false
  }
  if (!usesPosixPermissions) {
    return true
  }
  try {
    fsAdapter.accessSync(targetPath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function getPlatformRemediation(
  target: SupportedPlatformTarget,
  status: OcrRuntimeStatus,
  missingLanguages: readonly string[]
): string | null {
  if (status === 'ready') {
    return null
  }

  if (status === 'unsupported_target') {
    return 'Orbit OCR supports Windows x64, macOS Apple Silicon (arm64), and Linux x64.'
  }

  if (target === 'linux-x64') {
    if (status === 'missing_language_pack' && missingLanguages.length > 0) {
      const pkgs = missingLanguages.map((lang) => `tesseract-ocr-${lang}`).join(' ')
      return `Install missing Debian/Ubuntu OCR language packs: sudo apt-get install ${pkgs}`
    }
    if (status === 'not_executable') {
      return 'Ensure the system Tesseract binary is executable (chmod 0755 /usr/bin/tesseract) or reinstall tesseract-ocr.'
    }
    return 'Install Tesseract and required English/Bengali packs: sudo apt-get install tesseract-ocr tesseract-ocr-eng tesseract-ocr-ben'
  }

  if (target === 'darwin-arm64') {
    if (status === 'missing_language_pack' || status === 'missing_tessdata') {
      return 'Reinstall Orbit for macOS Apple Silicon to restore bundled eng and ben OCR traineddata files.'
    }
    if (status === 'not_executable') {
      return 'Bundled macOS Tesseract binary lacks execute permissions or was stripped of code signature. Reinstall Orbit.'
    }
    return 'Bundled macOS Apple Silicon Tesseract runtime was not found under application resources. Reinstall Orbit or ensure darwin-arm64 binaries were packaged.'
  }

  // win32-x64
  if (status === 'missing_language_pack' || status === 'missing_tessdata') {
    return 'Reinstall Orbit to restore bundled eng.traineddata and ben.traineddata files under resources/tessdata.'
  }
  return 'Bundled Windows Tesseract OCR runtime was not found. Reinstall Orbit.'
}

function resolveExecutableCandidates(
  target: SupportedPlatformTarget,
  platform: NodeJS.Platform,
  resourcesBasePath: string,
  linuxCandidates?: readonly string[]
): {
  readonly runtimeSource: OcrRuntimeResolution['runtimeSource']
  readonly candidates: string[]
} {
  const exeName = formatExecutableName('tesseract', platform)

  if (target === 'win32-x64') {
    return {
      runtimeSource: 'bundled-win32',
      candidates: [path.join(resourcesBasePath, 'bin', 'tesseract', exeName)]
    }
  }

  if (target === 'darwin-arm64') {
    return {
      runtimeSource: 'bundled-darwin-arm64',
      candidates: [
        path.join(resourcesBasePath, 'bin', 'tesseract', 'darwin-arm64', exeName),
        path.join(resourcesBasePath, 'bin', 'tesseract', exeName)
      ]
    }
  }

  if (target === 'linux-x64') {
    const trustedSystem = [...(linuxCandidates ?? TRUSTED_LINUX_TESSERACT_PATHS)]
    const bundledOptional = path.join(resourcesBasePath, 'bin', 'tesseract', 'linux-x64', exeName)
    return {
      runtimeSource: 'system-linux',
      candidates: [...trustedSystem, bundledOptional]
    }
  }

  return {
    runtimeSource: 'unsupported',
    candidates: []
  }
}

function resolveTessdataCandidates(
  target: SupportedPlatformTarget,
  resourcesBasePath: string,
  linuxCandidates?: readonly string[]
): string[] {
  const bundled = path.join(resourcesBasePath, 'tessdata')
  if (target === 'linux-x64') {
    return [bundled, ...(linuxCandidates ?? TRUSTED_LINUX_TESSDATA_PATHS)]
  }
  return [bundled]
}

function findMissingLanguages(
  fsAdapter: OcrResolverFsAdapter,
  tessdataPath: string,
  language: string
): string[] {
  const requiredComponents = parseOcrLanguageComponents(language)
  const missing: string[] = []
  for (const code of requiredComponents) {
    const traineddataPath = path.join(tessdataPath, `${code}.traineddata`)
    if (!fsAdapter.existsSync(traineddataPath)) {
      missing.push(code)
      continue
    }
    try {
      const stat = fsAdapter.statSync(traineddataPath)
      if (!stat.isFile() || stat.size <= 0) {
        missing.push(code)
      }
    } catch {
      missing.push(code)
    }
  }
  return missing
}

function resolveDevResourcesFallback(baseDir?: string, appPath?: string): string {
  if (appPath && appPath.trim().length > 0) {
    return path.resolve(appPath, 'resources')
  }

  const probeRoots = [
    baseDir ? path.resolve(baseDir, '../../../../../resources') : '',
    path.resolve(__dirname, '../../../../../resources'),
    path.resolve(__dirname, '../../resources'),
    path.resolve(__dirname, '../../../resources')
  ].filter((candidate) => candidate.length > 0)

  for (const candidate of probeRoots) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }

  return path.resolve(__dirname, '../../../../../resources')
}

/**
 * Resolves and validates the platform-appropriate Tesseract OCR executable and tessdata directory.
 * Uses Orbit's centralized platform abstraction without spawning any shell processes.
 */
export function resolveOcrRuntime(options: ResolveOcrRuntimeOptions = {}): OcrRuntimeResolution {
  const capabilities = getPlatformCapabilities(options.platform, options.arch)
  const fsAdapter = getFsAdapter(options.fsAdapter)
  const rawResourcesPath =
    options.resourcesPath !== undefined
      ? options.resourcesPath
      : (process.resourcesPath ?? process.env['ORBIT_RESOURCES_PATH'])
  const effectiveResourcesPath =
    typeof rawResourcesPath === 'string' && rawResourcesPath.trim().length > 0
      ? rawResourcesPath
      : undefined

  const mode: 'development' | 'packaged' =
    (options.isPackaged ?? Boolean(effectiveResourcesPath && !process.env['VITEST']))
      ? 'packaged'
      : 'development'

  const fallbackResourcesDir = resolveDevResourcesFallback(options.baseDir, options.appPath)
  const resourcesBasePath =
    resolveResourcesBasePath({
      resourcesPath: effectiveResourcesPath,
      fallbackDir: fallbackResourcesDir
    }) ?? fallbackResourcesDir

  if (capabilities.target === 'unsupported' && !options.executablePathOverride) {
    return {
      status: 'unsupported_target',
      available: false,
      target: 'unsupported',
      platform: capabilities.platform,
      arch: capabilities.arch,
      mode,
      runtimeSource: 'unsupported',
      executablePath: null,
      executableDir: null,
      tessdataPath: null,
      missingLanguages: [],
      checkedExecutablePaths: [],
      checkedTessdataPaths: [],
      message: `Unsupported OCR platform target: ${capabilities.platform}-${capabilities.arch}.`,
      remediation: getPlatformRemediation('unsupported', 'unsupported_target', [])
    }
  }

  // Resolve executable path (explicit override or platform strategy)
  const checkedExecutablePaths: string[] = []
  let selectedExecutablePath: string | null = null
  let runtimeSource: OcrRuntimeResolution['runtimeSource']
  let existingNonExecutablePath: string | null = null

  if (options.executablePathOverride) {
    runtimeSource = 'override'
    const normalizedOverride = path.resolve(options.executablePathOverride)
    checkedExecutablePaths.push(normalizedOverride)
    if (fsAdapter.existsSync(normalizedOverride)) {
      if (
        checkExecutablePermissions(fsAdapter, normalizedOverride, capabilities.usesPosixPermissions)
      ) {
        selectedExecutablePath = normalizedOverride
      } else {
        existingNonExecutablePath = normalizedOverride
      }
    }
  } else {
    const { runtimeSource: targetSource, candidates } = resolveExecutableCandidates(
      capabilities.target,
      capabilities.platform,
      resourcesBasePath,
      options.linuxSystemExecutableCandidates
    )
    runtimeSource = targetSource

    for (const candidate of candidates) {
      const normalized = path.resolve(candidate)
      checkedExecutablePaths.push(normalized)
      if (!fsAdapter.existsSync(normalized)) {
        continue
      }

      // Bundled binaries must resolve inside resourcesBasePath to prevent symlink escape
      const isBundledCandidate =
        targetSource === 'bundled-win32' ||
        targetSource === 'bundled-darwin-arm64' ||
        normalized.startsWith(path.resolve(resourcesBasePath))

      if (isBundledCandidate) {
        const canonicalBase = safeResolveRealpath(fsAdapter, resourcesBasePath)
        const canonicalCandidate = safeResolveRealpath(fsAdapter, normalized)
        if (!isPathContainedInDirectory(canonicalBase, canonicalCandidate)) {
          continue
        }
      }

      if (checkExecutablePermissions(fsAdapter, normalized, capabilities.usesPosixPermissions)) {
        selectedExecutablePath = normalized
        break
      }

      if (!existingNonExecutablePath) {
        existingNonExecutablePath = normalized
      }
    }
  }

  // Resolve tessdata path even if executable check failed, so diagnostics report full state
  const checkedTessdataPaths: string[] = []
  let selectedTessdataPath: string | null = null

  if (options.tessdataPathOverride) {
    const normalizedTessdata = path.resolve(options.tessdataPathOverride)
    checkedTessdataPaths.push(normalizedTessdata)
    if (fsAdapter.existsSync(normalizedTessdata) && isDirectory(fsAdapter, normalizedTessdata)) {
      selectedTessdataPath = normalizedTessdata
    }
  } else {
    const tessCandidates = resolveTessdataCandidates(
      capabilities.target,
      resourcesBasePath,
      options.linuxSystemTessdataCandidates
    )
    for (const candidate of tessCandidates) {
      const normalized = path.resolve(candidate)
      checkedTessdataPaths.push(normalized)
      if (fsAdapter.existsSync(normalized) && isDirectory(fsAdapter, normalized)) {
        if (options.language) {
          const missingInCandidate = findMissingLanguages(fsAdapter, normalized, options.language)
          if (missingInCandidate.length === 0) {
            selectedTessdataPath = normalized
            break
          }
          if (!selectedTessdataPath) {
            selectedTessdataPath = normalized
          }
        } else {
          selectedTessdataPath = normalized
          break
        }
      }
    }
  }

  if (existingNonExecutablePath && !selectedExecutablePath) {
    return {
      status: 'not_executable',
      available: false,
      target: capabilities.target,
      platform: capabilities.platform,
      arch: capabilities.arch,
      mode,
      runtimeSource,
      executablePath: existingNonExecutablePath,
      executableDir: path.dirname(existingNonExecutablePath),
      tessdataPath: selectedTessdataPath,
      missingLanguages: [],
      checkedExecutablePaths,
      checkedTessdataPaths,
      message: `Tesseract binary exists at '${path.basename(existingNonExecutablePath)}' but lacks execute permissions or is not a regular file.`,
      remediation: getPlatformRemediation(capabilities.target, 'not_executable', [])
    }
  }

  if (!selectedExecutablePath) {
    return {
      status: 'missing_executable',
      available: false,
      target: capabilities.target,
      platform: capabilities.platform,
      arch: capabilities.arch,
      mode,
      runtimeSource,
      executablePath: null,
      executableDir: null,
      tessdataPath: selectedTessdataPath,
      missingLanguages: [],
      checkedExecutablePaths,
      checkedTessdataPaths,
      message: `Tesseract OCR executable could not be found for ${capabilities.platform}-${capabilities.arch}.`,
      remediation: getPlatformRemediation(capabilities.target, 'missing_executable', [])
    }
  }

  if (!selectedTessdataPath) {
    return {
      status: 'missing_tessdata',
      available: false,
      target: capabilities.target,
      platform: capabilities.platform,
      arch: capabilities.arch,
      mode,
      runtimeSource,
      executablePath: selectedExecutablePath,
      executableDir: path.dirname(selectedExecutablePath),
      tessdataPath: null,
      missingLanguages: options.language ? parseOcrLanguageComponents(options.language) : [],
      checkedExecutablePaths,
      checkedTessdataPaths,
      message: `Tesseract OCR tessdata directory could not be found for ${capabilities.platform}-${capabilities.arch}.`,
      remediation: getPlatformRemediation(capabilities.target, 'missing_tessdata', [])
    }
  }

  if (options.language !== undefined) {
    const requestedComponents = parseOcrLanguageComponents(options.language)
    if (requestedComponents.length === 0) {
      return {
        status: 'missing_language_pack',
        available: false,
        target: capabilities.target,
        platform: capabilities.platform,
        arch: capabilities.arch,
        mode,
        runtimeSource,
        executablePath: selectedExecutablePath,
        executableDir: path.dirname(selectedExecutablePath),
        tessdataPath: selectedTessdataPath,
        missingLanguages: [options.language],
        checkedExecutablePaths,
        checkedTessdataPaths,
        message: `Invalid or unsupported OCR language specification: '${options.language}'.`,
        remediation: getPlatformRemediation(capabilities.target, 'missing_language_pack', [
          'eng',
          'ben'
        ])
      }
    }

    const missingLanguages = findMissingLanguages(fsAdapter, selectedTessdataPath, options.language)
    if (missingLanguages.length > 0) {
      return {
        status: 'missing_language_pack',
        available: false,
        target: capabilities.target,
        platform: capabilities.platform,
        arch: capabilities.arch,
        mode,
        runtimeSource,
        executablePath: selectedExecutablePath,
        executableDir: path.dirname(selectedExecutablePath),
        tessdataPath: selectedTessdataPath,
        missingLanguages,
        checkedExecutablePaths,
        checkedTessdataPaths,
        message: `Missing OCR traineddata for language(s): ${missingLanguages.join(', ')}.`,
        remediation: getPlatformRemediation(
          capabilities.target,
          'missing_language_pack',
          missingLanguages
        )
      }
    }
  }

  return {
    status: 'ready',
    available: true,
    target: capabilities.target,
    platform: capabilities.platform,
    arch: capabilities.arch,
    mode,
    runtimeSource,
    executablePath: selectedExecutablePath,
    executableDir: path.dirname(selectedExecutablePath),
    tessdataPath: selectedTessdataPath,
    missingLanguages: [],
    checkedExecutablePaths,
    checkedTessdataPaths,
    message: 'Tesseract OCR runtime is ready.',
    remediation: null
  }
}

/**
 * Converts an unresolved `OcrRuntimeResolution` into a structured `DocumentExtractionError`.
 */
export function toOcrRuntimeError(
  resolution: OcrRuntimeResolution,
  requestedLanguage?: string
): DocumentExtractionError {
  const details = {
    status: resolution.status,
    target: resolution.target,
    platform: resolution.platform,
    arch: resolution.arch,
    runtimeSource: resolution.runtimeSource,
    missingLanguages: resolution.missingLanguages,
    remediation: resolution.remediation
  }

  if (resolution.status === 'missing_language_pack' || resolution.status === 'missing_tessdata') {
    const langLabel =
      resolution.missingLanguages.length > 0
        ? resolution.missingLanguages.join('+')
        : (requestedLanguage ?? 'unknown')
    return DocumentErrors.extractionOcrLanguageUnavailable(langLabel, details)
  }

  const msg = resolution.remediation
    ? `${resolution.message} ${resolution.remediation}`
    : resolution.message

  return DocumentErrors.extractionOcrEngineUnavailable(details, msg)
}
