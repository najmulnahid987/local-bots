import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  resolveDocxWorkerPath,
  UtilityProcessExecutionBoundary
} from './documents/extraction/execution-boundary'
import { NativeTesseractEngine } from './documents/extraction/ocr/tesseract-engine'
import { DocxExtractor } from './documents/extraction/docx/docx-extractor'

describe('Packaged Runtime Path Hardening (Step 17.2.3)', () => {
  const projectRoot = path.resolve(__dirname, '../..')
  const originalCwd = process.cwd()
  const tempDirs: string[] = []

  afterEach(async () => {
    process.chdir(originalCwd)
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await fs.promises.rm(dir, { recursive: true, force: true })
    }
  })

  it('1. resolves docx-parser-worker.js deterministically and independently of process.cwd()', async () => {
    const unrelatedCwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-cwd-worker-'))
    tempDirs.push(unrelatedCwd)
    process.chdir(unrelatedCwd)

    // Source-tree resolution (Vitest)
    const fromSource = resolveDocxWorkerPath()
    expect(path.isAbsolute(fromSource)).toBe(true)
    expect(fromSource).toBe(path.resolve(projectRoot, 'out/main/docx-parser-worker.js'))
    expect(fromSource.startsWith(unrelatedCwd)).toBe(false)

    // Packaged ASAR main bundle resolution (out/main/index.js)
    const asarMainDir = path.join('C:', 'Orbit', 'resources', 'app.asar', 'out', 'main')
    const expectedAsarWorker = path.join(asarMainDir, 'docx-parser-worker.js')
    const fromAsarMain = resolveDocxWorkerPath({
      baseDir: asarMainDir,
      existsSync: (p) => path.resolve(p) === path.resolve(expectedAsarWorker)
    })
    expect(fromAsarMain).toBe(path.resolve(expectedAsarWorker))

    // Chunk resolution (out/main/chunks/*.js)
    const asarChunkDir = path.join(asarMainDir, 'chunks')
    const fromAsarChunk = resolveDocxWorkerPath({
      baseDir: asarChunkDir,
      existsSync: (p) => path.resolve(p) === path.resolve(expectedAsarWorker)
    })
    expect(fromAsarChunk).toBe(path.resolve(expectedAsarWorker))
  })

  it('2. fails closed with EXTRACTION_WORKER_UNAVAILABLE when worker bundle is missing', async () => {
    const missingDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-missing-worker-'))
    tempDirs.push(missingDir)

    const boundary = new UtilityProcessExecutionBoundary(
      path.join(missingDir, 'docx-parser-worker.js')
    )

    await expect(
      boundary.execute(
        new DocxExtractor(),
        { bytes: Buffer.from('not-a-docx') },
        {
          limits: {
            timeoutMs: 5000,
            maxInputSizeBytes: 1024 * 1024,
            maxOutputSizeBytes: 1024 * 1024,
            maxPages: 10
          }
        }
      )
    ).rejects.toThrow(expect.objectContaining({ code: 'EXTRACTION_WORKER_UNAVAILABLE' }))
  })

  it('3. resolves OCR executable and tessdata from process.resourcesPath and ignores unrelated process.cwd()', async () => {
    const fakeResourcesRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-res-'))
    const unrelatedCwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-cwd-ocr-'))
    tempDirs.push(fakeResourcesRoot, unrelatedCwd)

    // Create a decoy resources/ directory in cwd to verify cwd is ignored
    const decoyExeDir = path.join(unrelatedCwd, 'resources', 'bin', 'tesseract')
    const decoyTessDir = path.join(unrelatedCwd, 'resources', 'tessdata')
    await fs.promises.mkdir(decoyExeDir, { recursive: true })
    await fs.promises.mkdir(decoyTessDir, { recursive: true })
    await fs.promises.writeFile(path.join(decoyExeDir, 'tesseract.exe'), '')

    // Create packaged resourcesPath layout
    const pkgExeDir = path.join(fakeResourcesRoot, 'bin', 'tesseract')
    const pkgTessDir = path.join(fakeResourcesRoot, 'tessdata')
    await fs.promises.mkdir(pkgExeDir, { recursive: true })
    await fs.promises.mkdir(pkgTessDir, { recursive: true })
    const pkgExePath = path.join(pkgExeDir, 'tesseract.exe')
    await fs.promises.writeFile(pkgExePath, '')

    process.chdir(unrelatedCwd)

    const resolvedExe = NativeTesseractEngine.resolveBundledExecutable({
      resourcesPath: fakeResourcesRoot,
      platform: 'win32',
      arch: 'x64'
    })
    const resolvedTessdata = NativeTesseractEngine.resolveBundledTessdata({
      resourcesPath: fakeResourcesRoot,
      platform: 'win32',
      arch: 'x64'
    })

    expect(resolvedExe).toBe(path.resolve(pkgExePath))
    expect(resolvedTessdata).toBe(path.resolve(pkgTessDir))
    expect(resolvedExe.startsWith(unrelatedCwd)).toBe(false)
    expect(resolvedTessdata.startsWith(unrelatedCwd)).toBe(false)

    // macOS arm64 packaged bundle also resolves under resourcesPath and ignores unrelated cwd
    const macExeDir = path.join(fakeResourcesRoot, 'bin', 'tesseract', 'darwin-arm64')
    await fs.promises.mkdir(macExeDir, { recursive: true })
    const macExePath = path.join(macExeDir, 'tesseract')
    await fs.promises.writeFile(macExePath, '')
    expect(
      NativeTesseractEngine.resolveBundledExecutable({
        resourcesPath: fakeResourcesRoot,
        platform: 'darwin',
        arch: 'arm64'
      })
    ).toBe(path.resolve(macExePath))

    // Dev fallback also resolves cleanly without cwd dependence
    const devExe = NativeTesseractEngine.resolveBundledExecutable({
      resourcesPath: '',
      platform: 'win32',
      arch: 'x64'
    })
    const devTessdata = NativeTesseractEngine.resolveBundledTessdata({
      resourcesPath: '',
      platform: 'win32',
      arch: 'x64'
    })
    expect(devExe).toBe(path.resolve(projectRoot, 'resources/bin/tesseract/tesseract.exe'))
    expect(devTessdata).toBe(path.resolve(projectRoot, 'resources/tessdata'))
  })

  it('4. emits sanitized, actionable errors when OCR binary or tessdata directory is missing', async () => {
    const missingRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-ocr-missing-'))
    tempDirs.push(missingRoot)

    const missingExePath = path.join(missingRoot, 'bin', 'tesseract', 'tesseract.exe')
    const missingTessdataPath = path.join(missingRoot, 'tessdata')
    const fakeImagePath = path.join(missingRoot, 'page_1.png')
    await fs.promises.writeFile(fakeImagePath, Buffer.from('png'))

    const missingExeEngine = new NativeTesseractEngine(missingExePath, missingTessdataPath)
    expect(missingExeEngine.isAvailable).toBe(false)

    let exeErr: unknown
    try {
      await missingExeEngine.executeOcr(fakeImagePath, path.join(missingRoot, 'out'), {
        language: 'eng'
      })
    } catch (err) {
      exeErr = err
    }
    expect(exeErr).toMatchObject({ code: 'EXTRACTION_OCR_ENGINE_UNAVAILABLE' })
    expect((exeErr as Error).message).not.toContain(missingRoot)
    expect((exeErr as Error).message).toContain('Tesseract OCR executable is missing')

    // Now create executable with execute permission so tessdata check runs
    await fs.promises.mkdir(path.dirname(missingExePath), { recursive: true })
    await fs.promises.writeFile(missingExePath, '')
    await fs.promises.chmod(missingExePath, 0o755)

    const missingTessEngine = new NativeTesseractEngine(missingExePath, missingTessdataPath)
    let tessErr: unknown
    try {
      await missingTessEngine.executeOcr(fakeImagePath, path.join(missingRoot, 'out'), {
        language: 'eng'
      })
    } catch (err) {
      tessErr = err
    }
    expect(tessErr).toMatchObject({ code: 'EXTRACTION_OCR_LANGUAGE_UNAVAILABLE' })
    expect((tessErr as Error).message).not.toContain(missingRoot)
  })
})
