import { describe, it, expect, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  resolveOcrRuntime,
  toOcrRuntimeError,
  parseOcrLanguageComponents,
  type OcrResolverFsAdapter
} from './ocr-runtime-resolver'

interface MockFileEntry {
  readonly kind: 'file' | 'dir'
  readonly size: number
  readonly executable?: boolean
  readonly realpath?: string
}

function createVirtualFs(entries: Record<string, MockFileEntry>): Partial<OcrResolverFsAdapter> {
  const normalizedMap = new Map<string, MockFileEntry>()
  for (const [k, v] of Object.entries(entries)) {
    normalizedMap.set(path.resolve(k), v)
  }

  return {
    existsSync: (targetPath: string) => normalizedMap.has(path.resolve(targetPath)),
    statSync: (targetPath: string) => {
      const entry = normalizedMap.get(path.resolve(targetPath))
      if (!entry) {
        const err = new Error(`ENOENT: ${targetPath}`) as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
      return {
        isFile: () => entry.kind === 'file',
        isDirectory: () => entry.kind === 'dir',
        size: entry.size
      }
    },
    accessSync: (targetPath: string, mode?: number) => {
      const entry = normalizedMap.get(path.resolve(targetPath))
      if (!entry) {
        const err = new Error(`ENOENT: ${targetPath}`) as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
      if (mode === fs.constants.X_OK && entry.executable === false) {
        const err = new Error(`EACCES: permission denied: ${targetPath}`) as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
    },
    realpathSync: (targetPath: string) => {
      const resolved = path.resolve(targetPath)
      return normalizedMap.get(resolved)?.realpath ?? resolved
    }
  }
}

describe('Cross-Platform OCR Runtime Resolver (Step 18.4)', () => {
  it('resolves bundled Windows x64 executable and shared eng+ben tessdata (real files)', () => {
    const projectRoot = path.resolve(__dirname, '../../../../..')
    const resolution = resolveOcrRuntime({
      platform: 'win32',
      arch: 'x64',
      isPackaged: false,
      appPath: projectRoot,
      resourcesPath: '',
      language: 'eng+ben'
    })

    expect(resolution.status).toBe('ready')
    expect(resolution.available).toBe(true)
    expect(resolution.target).toBe('win32-x64')
    expect(resolution.runtimeSource).toBe('bundled-win32')
    expect(resolution.executablePath).toBe(
      path.resolve(projectRoot, 'resources', 'bin', 'tesseract', 'tesseract.exe')
    )
    expect(resolution.tessdataPath).toBe(path.resolve(projectRoot, 'resources', 'tessdata'))
    expect(resolution.missingLanguages).toEqual([])
  })

  it('resolves macOS ARM64 bundled runtime (mocked POSIX filesystem, no .exe assumption)', () => {
    const macResources = path.resolve('/Applications/Orbit.app/Contents/Resources')
    const macExe = path.join(macResources, 'bin', 'tesseract', 'darwin-arm64', 'tesseract')
    const tessDir = path.join(macResources, 'tessdata')

    const fsAdapter = createVirtualFs({
      [macResources]: { kind: 'dir', size: 0 },
      [macExe]: { kind: 'file', size: 2_500_000, executable: true },
      [tessDir]: { kind: 'dir', size: 0 },
      [path.join(tessDir, 'eng.traineddata')]: { kind: 'file', size: 4_113_088 },
      [path.join(tessDir, 'ben.traineddata')]: { kind: 'file', size: 855_841 }
    })

    const resolution = resolveOcrRuntime({
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      resourcesPath: macResources,
      language: 'eng+ben',
      fsAdapter
    })

    expect(resolution.status).toBe('ready')
    expect(resolution.available).toBe(true)
    expect(resolution.target).toBe('darwin-arm64')
    expect(resolution.runtimeSource).toBe('bundled-darwin-arm64')
    expect(resolution.executablePath).toBe(macExe)
    expect(resolution.executablePath).not.toMatch(/\.exe$/i)
    expect(resolution.tessdataPath).toBe(tessDir)
  })

  it('resolves Linux x64 trusted system Tesseract and distro tessdata fallback (mocked)', () => {
    const linuxResources = path.resolve('/opt/Orbit/resources')
    const systemExe = path.resolve('/usr/bin/tesseract')
    const systemTessdata = path.resolve('/usr/share/tesseract-ocr/5/tessdata')

    const fsAdapter = createVirtualFs({
      [linuxResources]: { kind: 'dir', size: 0 },
      [systemExe]: { kind: 'file', size: 120_000, executable: true },
      [systemTessdata]: { kind: 'dir', size: 0 },
      [path.join(systemTessdata, 'eng.traineddata')]: { kind: 'file', size: 4_000_000 },
      [path.join(systemTessdata, 'ben.traineddata')]: { kind: 'file', size: 800_000 }
    })

    const resolution = resolveOcrRuntime({
      platform: 'linux',
      arch: 'x64',
      isPackaged: true,
      resourcesPath: linuxResources,
      language: 'eng+ben',
      linuxSystemExecutableCandidates: [systemExe, '/usr/local/bin/tesseract'],
      linuxSystemTessdataCandidates: [systemTessdata],
      fsAdapter
    })

    expect(resolution.status).toBe('ready')
    expect(resolution.available).toBe(true)
    expect(resolution.target).toBe('linux-x64')
    expect(resolution.runtimeSource).toBe('system-linux')
    expect(resolution.executablePath).toBe(systemExe)
    expect(resolution.tessdataPath).toBe(systemTessdata)
  })

  it('rejects unsupported architectures (darwin-x64, linux-arm64, win32-arm64)', () => {
    for (const [platform, arch] of [
      ['darwin', 'x64'],
      ['linux', 'arm64'],
      ['win32', 'arm64']
    ] as const) {
      const resolution = resolveOcrRuntime({ platform, arch })
      expect(resolution.status).toBe('unsupported_target')
      expect(resolution.available).toBe(false)
      expect(resolution.target).toBe('unsupported')
      expect(toOcrRuntimeError(resolution).code).toBe('EXTRACTION_OCR_ENGINE_UNAVAILABLE')
    }
  })

  it('rejects unsupported platforms (freebsd-x64)', () => {
    const resolution = resolveOcrRuntime({
      platform: 'freebsd',
      arch: 'x64'
    })
    expect(resolution.status).toBe('unsupported_target')
    expect(resolution.available).toBe(false)
    expect(resolution.message).toContain('Unsupported OCR platform target: freebsd-x64')
  })

  it('returns actionable Linux missing_executable remediation when system tesseract is absent', () => {
    const linuxResources = path.resolve('/opt/Orbit/resources')
    const bundledTessdata = path.join(linuxResources, 'tessdata')

    const fsAdapter = createVirtualFs({
      [linuxResources]: { kind: 'dir', size: 0 },
      [bundledTessdata]: { kind: 'dir', size: 0 },
      [path.join(bundledTessdata, 'eng.traineddata')]: { kind: 'file', size: 4_000_000 },
      [path.join(bundledTessdata, 'ben.traineddata')]: { kind: 'file', size: 800_000 }
    })

    const resolution = resolveOcrRuntime({
      platform: 'linux',
      arch: 'x64',
      isPackaged: true,
      resourcesPath: linuxResources,
      language: 'eng+ben',
      fsAdapter
    })

    expect(resolution.status).toBe('missing_executable')
    expect(resolution.available).toBe(false)
    expect(resolution.remediation).toContain(
      'sudo apt-get install tesseract-ocr tesseract-ocr-eng tesseract-ocr-ben'
    )
    const err = toOcrRuntimeError(resolution)
    expect(err.code).toBe('EXTRACTION_OCR_ENGINE_UNAVAILABLE')
  })

  it('reports missing_tessdata when tessdata directory does not exist', () => {
    const macResources = path.resolve('/Applications/Orbit.app/Contents/Resources')
    const macExe = path.join(macResources, 'bin', 'tesseract', 'darwin-arm64', 'tesseract')

    const fsAdapter = createVirtualFs({
      [macResources]: { kind: 'dir', size: 0 },
      [macExe]: { kind: 'file', size: 2_500_000, executable: true }
    })

    const resolution = resolveOcrRuntime({
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      resourcesPath: macResources,
      language: 'eng',
      fsAdapter
    })

    expect(resolution.status).toBe('missing_tessdata')
    expect(resolution.available).toBe(false)
    expect(toOcrRuntimeError(resolution, 'eng').code).toBe('EXTRACTION_OCR_LANGUAGE_UNAVAILABLE')
  })

  it('detects missing Bengali language pack individually while English is present', () => {
    const linuxResources = path.resolve('/opt/Orbit/resources')
    const systemExe = path.resolve('/usr/bin/tesseract')
    const bundledTessdata = path.join(linuxResources, 'tessdata')

    const fsAdapter = createVirtualFs({
      [linuxResources]: { kind: 'dir', size: 0 },
      [systemExe]: { kind: 'file', size: 120_000, executable: true },
      [bundledTessdata]: { kind: 'dir', size: 0 },
      [path.join(bundledTessdata, 'eng.traineddata')]: { kind: 'file', size: 4_000_000 }
    })

    const engOnly = resolveOcrRuntime({
      platform: 'linux',
      arch: 'x64',
      isPackaged: true,
      resourcesPath: linuxResources,
      language: 'eng',
      linuxSystemExecutableCandidates: [systemExe],
      linuxSystemTessdataCandidates: [],
      fsAdapter
    })
    expect(engOnly.status).toBe('ready')

    const engPlusBen = resolveOcrRuntime({
      platform: 'linux',
      arch: 'x64',
      isPackaged: true,
      resourcesPath: linuxResources,
      language: 'eng+ben',
      linuxSystemExecutableCandidates: [systemExe],
      linuxSystemTessdataCandidates: [],
      fsAdapter
    })
    expect(engPlusBen.status).toBe('missing_language_pack')
    expect(engPlusBen.missingLanguages).toEqual(['ben'])
    expect(engPlusBen.remediation).toContain('tesseract-ocr-ben')
    const err = toOcrRuntimeError(engPlusBen, 'eng+ben')
    expect(err.code).toBe('EXTRACTION_OCR_LANGUAGE_UNAVAILABLE')
    expect(err.message).toContain("'ben'")
  })

  it('distinguishes not_executable POSIX permission error from missing executable', () => {
    const macResources = path.resolve('/Applications/Orbit.app/Contents/Resources')
    const macExe = path.join(macResources, 'bin', 'tesseract', 'darwin-arm64', 'tesseract')
    const tessDir = path.join(macResources, 'tessdata')

    const fsAdapter = createVirtualFs({
      [macResources]: { kind: 'dir', size: 0 },
      [macExe]: { kind: 'file', size: 2_500_000, executable: false },
      [tessDir]: { kind: 'dir', size: 0 },
      [path.join(tessDir, 'eng.traineddata')]: { kind: 'file', size: 4_000_000 }
    })

    const resolution = resolveOcrRuntime({
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      resourcesPath: macResources,
      language: 'eng',
      fsAdapter
    })

    expect(resolution.status).toBe('not_executable')
    expect(resolution.available).toBe(false)
    expect(resolution.executablePath).toBe(macExe)
    expect(resolution.remediation).toContain('execute permissions')
  })

  it('handles development and packaged modes plus paths containing spaces and Unicode', () => {
    const unicodeDevRoot = path.join(os.tmpdir(), 'orbit dev বাংলা workspace', 'Orbit App')
    const devExe = path.join(
      unicodeDevRoot,
      'resources',
      'bin',
      'tesseract',
      'darwin-arm64',
      'tesseract'
    )
    const devTess = path.join(unicodeDevRoot, 'resources', 'tessdata')

    const devFs = createVirtualFs({
      [unicodeDevRoot]: { kind: 'dir', size: 0 },
      [path.join(unicodeDevRoot, 'resources')]: { kind: 'dir', size: 0 },
      [devExe]: { kind: 'file', size: 2_000_000, executable: true },
      [devTess]: { kind: 'dir', size: 0 },
      [path.join(devTess, 'eng.traineddata')]: { kind: 'file', size: 1000 },
      [path.join(devTess, 'ben.traineddata')]: { kind: 'file', size: 1000 }
    })

    const devRes = resolveOcrRuntime({
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: false,
      appPath: unicodeDevRoot,
      resourcesPath: '',
      language: 'eng+ben',
      fsAdapter: devFs
    })
    expect(devRes.status).toBe('ready')
    expect(devRes.mode).toBe('development')
    expect(devRes.executablePath).toBe(devExe)

    const unicodePkgResources = path.join(
      os.tmpdir(),
      'Orbit Desktop বাংলা.app',
      'Contents',
      'Resources'
    )
    const pkgExe = path.join(unicodePkgResources, 'bin', 'tesseract', 'tesseract.exe')
    const pkgTess = path.join(unicodePkgResources, 'tessdata')
    const pkgFs = createVirtualFs({
      [unicodePkgResources]: { kind: 'dir', size: 0 },
      [pkgExe]: { kind: 'file', size: 2_000_000, executable: true },
      [pkgTess]: { kind: 'dir', size: 0 },
      [path.join(pkgTess, 'eng.traineddata')]: { kind: 'file', size: 1000 }
    })

    const pkgRes = resolveOcrRuntime({
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      resourcesPath: unicodePkgResources,
      language: 'eng',
      fsAdapter: pkgFs
    })
    expect(pkgRes.status).toBe('ready')
    expect(pkgRes.mode).toBe('packaged')
    expect(pkgRes.executablePath).toBe(pkgExe)
    expect(pkgRes.tessdataPath).toBe(pkgTess)
  })

  it('blocks symlink escapes outside bundled resources directory', () => {
    const macResources = path.resolve('/Applications/Orbit.app/Contents/Resources')
    const macExe = path.join(macResources, 'bin', 'tesseract', 'darwin-arm64', 'tesseract')
    const tessDir = path.join(macResources, 'tessdata')

    const fsAdapter = createVirtualFs({
      [macResources]: { kind: 'dir', size: 0 },
      [macExe]: {
        kind: 'file',
        size: 1000,
        executable: true,
        realpath: path.resolve('/tmp/untrusted/evil-tesseract')
      },
      [tessDir]: { kind: 'dir', size: 0 },
      [path.join(tessDir, 'eng.traineddata')]: { kind: 'file', size: 1000 }
    })

    const res = resolveOcrRuntime({
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      resourcesPath: macResources,
      language: 'eng',
      fsAdapter
    })

    expect(res.status).toBe('missing_executable')
    expect(res.available).toBe(false)
  })

  it('parses single and combined OCR languages deterministically and rejects injection strings', () => {
    expect(parseOcrLanguageComponents('eng')).toEqual(['eng'])
    expect(parseOcrLanguageComponents('ben')).toEqual(['ben'])
    expect(parseOcrLanguageComponents('eng+ben')).toEqual(['eng', 'ben'])
    expect(parseOcrLanguageComponents('eng+ben+eng')).toEqual(['eng', 'ben'])
    expect(parseOcrLanguageComponents('eng; rm -rf /')).toEqual([])

    const projectRoot = path.resolve(__dirname, '../../../../..')
    const invalidLangRes = resolveOcrRuntime({
      platform: 'win32',
      arch: 'x64',
      isPackaged: false,
      appPath: projectRoot,
      resourcesPath: '',
      language: 'eng; rm -rf /'
    })
    expect(invalidLangRes.status).toBe('missing_language_pack')
    expect(toOcrRuntimeError(invalidLangRes, 'eng; rm -rf /').code).toBe(
      'EXTRACTION_OCR_LANGUAGE_UNAVAILABLE'
    )
  })
})

describe('Tesseract Resource Static Resolution Compatibility', () => {
  it('resolveBundledExecutable avoids .exe on darwin/linux via NativeTesseractEngine', async () => {
    const { NativeTesseractEngine } = await import('./tesseract-engine')
    const existsMock = vi
      .fn()
      .mockImplementation((p: string) => p.endsWith('darwin-arm64' + path.sep + 'tesseract'))
    const macExe = NativeTesseractEngine.resolveBundledExecutable({
      platform: 'darwin',
      arch: 'arm64',
      resourcesPath: path.resolve('/mock/Resources'),
      existsSync: existsMock
    })
    expect(macExe).toBe(path.resolve('/mock/Resources', 'bin/tesseract/darwin-arm64/tesseract'))
    expect(macExe).not.toMatch(/\.exe$/i)

    const linuxExe = NativeTesseractEngine.resolveBundledExecutable({
      platform: 'linux',
      arch: 'x64',
      resourcesPath: path.resolve('/mock/Resources'),
      existsSync: (p: string) => path.normalize(p) === path.normalize('/usr/bin/tesseract')
    })
    expect(linuxExe).toBe('/usr/bin/tesseract')
  })
})
