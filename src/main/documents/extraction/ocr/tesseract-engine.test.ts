import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const spawnMock = vi.hoisted(() => vi.fn())
const terminateProcessTreeMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: spawnMock
  }
})

vi.mock('./process-tree-terminator', () => ({
  terminateProcessTree: terminateProcessTreeMock
}))

import { NativeTesseractEngine } from './tesseract-engine'
import { OcrTempStorageManager } from './temp-storage-manager'

interface FakeChildProcess extends EventEmitter {
  pid: number
  stderr: EventEmitter
  removeAllListeners: () => this
}

function createFakeChild(pid = 4242): FakeChildProcess {
  const proc = new EventEmitter() as FakeChildProcess
  proc.pid = pid
  proc.stderr = new EventEmitter()
  return proc
}

describe('NativeTesseractEngine Process Invocation & Security Hardening (Step 18.4)', () => {
  const tempRoots: string[] = []
  let fakeExePath: string
  let fakeTessdataDir: string
  let fakeImagePath: string
  let outputBasePath: string

  beforeEach(async () => {
    vi.clearAllMocks()
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-ocr env বাংলা space-'))
    tempRoots.push(root)

    fakeExePath = path.join(root, 'tesseract.exe')
    fakeTessdataDir = path.join(root, 'tessdata')
    fakeImagePath = path.join(root, 'page 1 বাংলা.png')
    outputBasePath = path.join(root, 'out_1')

    await fs.promises.mkdir(fakeTessdataDir, { recursive: true })
    await fs.promises.writeFile(fakeExePath, 'stub')
    await fs.promises.chmod(fakeExePath, 0o755)
    await fs.promises.writeFile(path.join(fakeTessdataDir, 'eng.traineddata'), 'eng-stub')
    await fs.promises.writeFile(path.join(fakeTessdataDir, 'ben.traineddata'), 'ben-stub')
    await fs.promises.writeFile(fakeImagePath, 'png-stub')
  })

  afterEach(async () => {
    vi.useRealTimers()
    for (const root of tempRoots.splice(0)) {
      await fs.promises.rm(root, { recursive: true, force: true })
    }
  })

  it('spawns with shell: false and strict argument array for eng, ben, and eng+ben', async () => {
    const engine = new NativeTesseractEngine(fakeExePath, fakeTessdataDir)

    for (const language of ['eng', 'ben', 'eng+ben'] as const) {
      const child = createFakeChild(1001)
      spawnMock.mockImplementationOnce(() => {
        queueMicrotask(() => {
          fs.writeFileSync(
            `${outputBasePath}.tsv`,
            'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
          )
          child.emit('exit', 0)
        })
        return child
      })

      const res = await engine.executeOcr(fakeImagePath, outputBasePath, { language })
      expect(res.tsvContent).toContain('level\tpage_num')

      const [cmd, args, opts] = spawnMock.mock.calls.at(-1)!
      expect(cmd).toBe(path.resolve(fakeExePath))
      expect(args).toEqual([fakeImagePath, outputBasePath, '-l', language, '--psm', '1', 'tsv'])
      expect(opts.shell).toBe(false)
      expect(opts.windowsHide).toBe(true)
      expect(opts.env?.['TESSDATA_PREFIX']).toBe(path.resolve(fakeTessdataDir))
    }
  })

  it('rejects missing Bengali traineddata before spawning process', async () => {
    await fs.promises.rm(path.join(fakeTessdataDir, 'ben.traineddata'))
    const engine = new NativeTesseractEngine(fakeExePath, fakeTessdataDir)

    await expect(
      engine.executeOcr(fakeImagePath, outputBasePath, { language: 'eng+ben' })
    ).rejects.toMatchObject({
      code: 'EXTRACTION_OCR_LANGUAGE_UNAVAILABLE'
    })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('enforces per-page timeout, kills process tree, and cleans up partial TSV output', async () => {
    vi.useFakeTimers()
    const engine = new NativeTesseractEngine(fakeExePath, fakeTessdataDir)
    const child = createFakeChild(7777)

    // Simulate partial TSV left before hang
    fs.writeFileSync(`${outputBasePath}.tsv`, 'partial-garbage')

    spawnMock.mockImplementationOnce(() => child)

    const promise = engine.executeOcr(fakeImagePath, outputBasePath, {
      language: 'eng',
      perPageTimeoutMs: 500
    })

    const expectation = expect(promise).rejects.toMatchObject({
      code: 'EXTRACTION_OCR_TIMEOUT'
    })

    await vi.advanceTimersByTimeAsync(501)
    await expectation

    expect(terminateProcessTreeMock).toHaveBeenCalledWith(7777)
    expect(fs.existsSync(`${outputBasePath}.tsv`)).toBe(false)
  })

  it('handles missing executable cleanly without spawning', async () => {
    const engine = new NativeTesseractEngine(
      path.join(tempRoots[0], 'missing-bin'),
      fakeTessdataDir
    )
    expect(engine.isAvailable).toBe(false)

    await expect(
      engine.executeOcr(fakeImagePath, outputBasePath, { language: 'eng' })
    ).rejects.toMatchObject({
      code: 'EXTRACTION_OCR_ENGINE_UNAVAILABLE'
    })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('maps synchronous and asynchronous EACCES permission errors to EXTRACTION_OCR_ENGINE_UNAVAILABLE', async () => {
    const engine = new NativeTesseractEngine(fakeExePath, fakeTessdataDir)

    spawnMock.mockImplementationOnce(() => {
      const err = new Error('spawn EACCES') as NodeJS.ErrnoException
      err.code = 'EACCES'
      throw err
    })

    await expect(
      engine.executeOcr(fakeImagePath, outputBasePath, { language: 'eng' })
    ).rejects.toMatchObject({
      code: 'EXTRACTION_OCR_ENGINE_UNAVAILABLE'
    })

    const child = createFakeChild(8888)
    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => {
        const err = new Error('emit EACCES') as NodeJS.ErrnoException
        err.code = 'EACCES'
        child.emit('error', err)
      })
      return child
    })

    await expect(
      engine.executeOcr(fakeImagePath, outputBasePath, { language: 'eng' })
    ).rejects.toMatchObject({
      code: 'EXTRACTION_OCR_ENGINE_UNAVAILABLE'
    })
  })

  it('sanitizes unexpected non-zero exit stderr and cleans up partial TSV output', async () => {
    const engine = new NativeTesseractEngine(fakeExePath, fakeTessdataDir)
    const child = createFakeChild(9999)
    fs.writeFileSync(`${outputBasePath}.tsv`, 'partial-output')

    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => {
        child.stderr.emit(
          'data',
          Buffer.from(
            'Error reading C:\\Users\\secret-doc\\page.png sk-proj-secret12345678901234567890'
          )
        )
        child.emit('exit', 2)
      })
      return child
    })

    let caught: unknown
    try {
      await engine.executeOcr(fakeImagePath, outputBasePath, { language: 'eng' })
    } catch (err) {
      caught = err
    }

    expect(caught).toMatchObject({ code: 'EXTRACTION_FAILED' })
    const message = (caught as Error).message
    expect(message).toContain('exit code 2')
    expect(message).not.toContain('secret-doc')
    expect(message).not.toContain('sk-proj-secret')
    expect(fs.existsSync(`${outputBasePath}.tsv`)).toBe(false)
  })
})

describe('OcrTempStorageManager Cross-Platform Paths & Cleanup (Step 18.4)', () => {
  it('creates isolated job directory with spaces/Unicode and cleans up reliably', async () => {
    const baseRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orbit-ocr-temp বাংলা space-')
    )
    try {
      const mgr = new OcrTempStorageManager(baseRoot)
      const job = await mgr.createJobDirectory()
      expect(fs.existsSync(job.dirPath)).toBe(true)

      const imgPath = job.getPageImagePath(1)
      const tsvPath = job.getPageTsvPath(1)
      fs.writeFileSync(imgPath, 'img')
      fs.writeFileSync(tsvPath, 'tsv')

      expect(() => job.getPageImagePath(0)).toThrow()

      await job.cleanup()
      expect(fs.existsSync(job.dirPath)).toBe(false)
    } finally {
      await fs.promises.rm(baseRoot, { recursive: true, force: true })
    }
  })
})
