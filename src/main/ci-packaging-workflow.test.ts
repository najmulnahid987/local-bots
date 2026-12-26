import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'

const projectRoot = path.resolve(__dirname, '../..')

interface WorkflowConfig {
  name: string
  on: Record<string, unknown>
  permissions: Record<string, unknown>
  concurrency: { group: string; 'cancel-in-progress': string | boolean }
  jobs: Record<
    string,
    {
      'runs-on': string
      permissions?: Record<string, string>
      env?: Record<string, string>
      steps: Array<{
        name?: string
        uses?: string
        with?: Record<string, unknown>
        run?: string
      }>
    }
  >
}

describe('Cross-Platform CI Packaging Workflow & Scripts (Step 18.6)', () => {
  it('1. validates GitHub Actions YAML structure, triggers, minimal permissions, and SHA-pinned actions', () => {
    const wfPath = path.join(projectRoot, '.github/workflows/cross-platform-packaging.yml')
    expect(fs.existsSync(wfPath)).toBe(true)

    const raw = fs.readFileSync(wfPath, 'utf8')
    const wf = parseYaml(raw) as WorkflowConfig

    expect(wf.on.pull_request).toBeDefined()
    expect(wf.on.push).toBeDefined()
    expect('workflow_dispatch' in wf.on).toBe(true)
    expect(wf.on.pull_request_target).toBeUndefined()

    expect(wf.permissions).toEqual({})
    expect(wf.concurrency?.group).toContain('github.workflow')

    const jobs = wf.jobs
    expect(Object.keys(jobs)).toEqual(['macos-arm64-unsigned', 'linux-x64-deb-unsigned'])

    expect(jobs['macos-arm64-unsigned']['runs-on']).toBe('macos-15')
    expect(jobs['macos-arm64-unsigned'].permissions).toEqual({ contents: 'read' })
    expect(jobs['macos-arm64-unsigned'].env?.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')

    expect(jobs['linux-x64-deb-unsigned']['runs-on']).toBe('ubuntu-24.04')
    expect(jobs['linux-x64-deb-unsigned'].permissions).toEqual({ contents: 'read' })

    // Every third-party action must be pinned to an exact 40-char commit SHA with version comment
    const shaRegex = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+@[0-9a-f]{40}$/
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps) {
        if (step.uses) {
          expect(step.uses, `${jobName} step '${step.name}' not SHA-pinned`).toMatch(shaRegex)
          expect(step.uses).not.toMatch(/gh-release|release/i)
        }
      }
    }

    // Must never invoke release publication, Developer ID certs, or notarization
    expect(raw).not.toMatch(/APPLE_ID|APPLE_API_KEY|CSC_LINK|gh release create|action-gh-release/i)
  })

  it('2. validates packaging scripts exist and macOS Tesseract builder pins upstream SHAs cleanly', () => {
    const requiredScripts = [
      'scripts/packaging/verify-runner-environment.mjs',
      'scripts/packaging/build-macos-tesseract-arm64.sh',
      'scripts/packaging/verify-electron-native-deps.mjs',
      'scripts/packaging/generate-build-manifest.mjs',
      'scripts/packaging/package-unsigned-target.mjs'
    ]
    for (const rel of requiredScripts) {
      expect(fs.existsSync(path.join(projectRoot, rel)), `Missing script ${rel}`).toBe(true)
    }

    const macScript = fs.readFileSync(
      path.join(projectRoot, 'scripts/packaging/build-macos-tesseract-arm64.sh'),
      'utf8'
    )
    expect(macScript).toContain('TESSERACT_VERSION="5.5.5"')
    expect(macScript).toContain('TESSERACT_COMMIT_SHA="4292f6890aa86ef64eba32090358f40f69dd6d28"')
    expect(macScript).toContain('LEPTONICA_VERSION="1.87.0"')
    expect(macScript).toContain(
      'LEPTONICA_TARBALL_SHA256="c73363397f96eb1295602bf44d708a994ad42046c791bf03ea0505d829bdb6a7"'
    )
    expect(macScript).toContain('otool -L')
    expect(macScript).toContain('install_name_tool')
    expect(macScript).toContain("! -name 'README.md'")
  })

  it('3. verifies verifyEnvironment() validates baseline versions and rejects mismatched architectures', async () => {
    const { verifyEnvironment, EXPECTED_TOOLCHAIN } =
      await import('../../scripts/packaging/verify-runner-environment.mjs')

    const winRes = verifyEnvironment({
      projectRoot,
      platform: 'win32',
      arch: 'x64',
      target: 'win32-x64',
      npmVersion: EXPECTED_TOOLCHAIN.npmVersion
    })
    expect(winRes.verified).toBe(true)
    expect(winRes.appVersion).toBe('1.0.0')
    expect(winRes.dependencies.electron).toBe('44.10.2')
    expect(winRes.dependencies['electron-builder']).toBe('26.18.0')
    expect(winRes.dependencies['better-sqlite3']).toBe('13.0.3')
    expect(winRes.dependencies['@napi-rs/canvas']).toBe('1.1.1')

    expect(() =>
      verifyEnvironment({
        projectRoot,
        platform: 'darwin',
        arch: 'x64',
        target: 'darwin-arm64'
      })
    ).toThrow(/Runner mismatch/)

    expect(() =>
      verifyEnvironment({
        projectRoot,
        platform: 'linux',
        arch: 'x64',
        target: 'linux-x64',
        reportHeader: {}
      })
    ).toThrow(/glibc runtime not detected/)

    const linuxRes = verifyEnvironment({
      projectRoot,
      platform: 'linux',
      arch: 'x64',
      target: 'linux-x64',
      npmVersion: '11.19.0',
      reportHeader: { glibcVersionRuntime: '2.39' }
    })
    expect(linuxRes.verified).toBe(true)
    expect(linuxRes.glibcVersion).toBe('2.39')
  })

  it('4. verifies buildManifestData() and verifyManifestIntegrity() produce tamper-evident unsigned manifests', async () => {
    const { buildManifestData, verifyManifestIntegrity } =
      await import('../../scripts/packaging/generate-build-manifest.mjs')

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-manifest-test-'))
    try {
      fs.writeFileSync(
        path.join(tmpRoot, 'package.json'),
        fs.readFileSync(path.join(projectRoot, 'package.json'))
      )
      fs.writeFileSync(
        path.join(tmpRoot, 'package-lock.json'),
        fs.readFileSync(path.join(projectRoot, 'package-lock.json'))
      )
      const distDir = path.join(tmpRoot, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      const fakeDeb = path.join(distDir, 'Orbit-1.0.0-linux-amd64.deb')
      fs.writeFileSync(fakeDeb, Buffer.from('fake-deb-payload'))

      const manifest = buildManifestData({
        projectRoot: tmpRoot,
        target: 'linux-x64',
        artifacts: [fakeDeb],
        commitSha: 'ab3d0e3c52c46f852aafb75bab35e1d8c2d5ca22',
        npmVersion: '11.19.0',
        linuxTesseractVersion: 'tesseract 5.3.4'
      })

      expect(manifest.candidateStatus).toBe('UNSIGNED_INTERNAL_CI_CANDIDATE')
      expect(manifest.appVersion).toBe('1.0.0')
      expect(manifest.artifacts[0].signed).toBe(false)
      expect(manifest.artifacts[0].notarized).toBe(false)

      const manifestPath = path.join(distDir, 'build-manifest-linux-x64.json')
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
      expect(verifyManifestIntegrity(manifestPath, tmpRoot)).toEqual({ verified: true, count: 1 })

      // Tampering detection
      fs.writeFileSync(fakeDeb, Buffer.from('tampered'))
      expect(() => verifyManifestIntegrity(manifestPath, tmpRoot)).toThrow(/Checksum mismatch/)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
