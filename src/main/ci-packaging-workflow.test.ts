import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'

const projectRoot = path.resolve(__dirname, '../..')

function readProjectVersion(): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  return pkg.version as string
}

function createTempProjectWithVersion(
  version: string,
  options: { lockVersion?: string; lockRootVersion?: string; electronOverride?: string } = {}
): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ci-version-test-'))
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  const lock = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package-lock.json'), 'utf8'))

  pkg.version = version
  lock.version = options.lockVersion ?? version
  if (lock.packages?.['']) {
    lock.packages[''].version = options.lockRootVersion ?? version
  }
  if (options.electronOverride && lock.packages?.['node_modules/electron']) {
    lock.packages['node_modules/electron'].version = options.electronOverride
  }

  fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify(pkg, null, 2))
  fs.writeFileSync(path.join(tmpRoot, 'package-lock.json'), JSON.stringify(lock, null, 2))
  return tmpRoot
}

interface WorkflowConfig {
  name: string
  on: Record<string, unknown>
  permissions: Record<string, unknown>
  concurrency: { group: string; 'cancel-in-progress': string | boolean }
  jobs: Record<
    string,
    {
      'runs-on': string
      needs?: string[]
      if?: string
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

describe('Official Cross-Platform Release Workflow & Packaging Scripts (Phase 18 / Step 2)', () => {
  it('1. validates unified release.yml YAML structure, triggers, least-privilege permissions, and SHA-pinned actions', () => {
    const wfPath = path.join(projectRoot, '.github/workflows/release.yml')
    expect(fs.existsSync(wfPath)).toBe(true)
    expect(
      fs.existsSync(path.join(projectRoot, '.github/workflows/cross-platform-packaging.yml'))
    ).toBe(false)

    const raw = fs.readFileSync(wfPath, 'utf8')
    const wf = parseYaml(raw) as WorkflowConfig

    expect(wf.on.pull_request).toBeDefined()
    expect(wf.on.push).toBeDefined()
    expect('workflow_dispatch' in wf.on).toBe(true)
    expect(wf.on.pull_request_target).toBeUndefined()

    const pushCfg = wf.on.push as { tags?: string[]; branches?: string[] }
    expect(pushCfg.tags).toBeDefined()
    expect(pushCfg.branches).toBeUndefined()

    expect(wf.permissions).toEqual({})
    expect(wf.concurrency?.group).toContain('github.workflow')

    const jobs = wf.jobs
    expect(Object.keys(jobs)).toEqual([
      'windows-x64',
      'linux-x64',
      'macos-arm64',
      'verify-release-assets',
      'prepare-draft-release'
    ])

    expect(jobs['windows-x64']['runs-on']).toBe('windows-2025')
    expect(jobs['windows-x64'].permissions).toEqual({ contents: 'read' })
    expect(jobs['windows-x64'].env?.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')

    expect(jobs['linux-x64']['runs-on']).toBe('ubuntu-24.04')
    expect(jobs['linux-x64'].permissions).toEqual({ contents: 'read' })

    expect(jobs['macos-arm64']['runs-on']).toBe('macos-15')
    expect(jobs['macos-arm64'].permissions).toEqual({ contents: 'read' })
    expect(jobs['macos-arm64'].env?.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')

    expect(jobs['verify-release-assets']['runs-on']).toBe('ubuntu-24.04')
    expect(jobs['verify-release-assets'].permissions).toEqual({ contents: 'read' })
    expect(jobs['verify-release-assets'].needs).toEqual(['windows-x64', 'linux-x64', 'macos-arm64'])
    expect(jobs['verify-release-assets'].if).toContain("github.event_name == 'pull_request'")
    expect(jobs['verify-release-assets'].if).toContain("github.event_name == 'workflow_dispatch'")

    expect(jobs['prepare-draft-release']['runs-on']).toBe('ubuntu-24.04')
    expect(jobs['prepare-draft-release'].permissions).toEqual({ contents: 'write' })
    expect(jobs['prepare-draft-release'].needs).toEqual(['windows-x64', 'linux-x64', 'macos-arm64'])
    expect(jobs['prepare-draft-release'].if).toContain("github.event_name == 'push'")
    expect(jobs['prepare-draft-release'].if).toContain("startsWith(github.ref, 'refs/tags/v')")
    expect(jobs['prepare-draft-release'].if).toContain("needs.windows-x64.result == 'success'")
    expect(jobs['prepare-draft-release'].if).toContain("needs.linux-x64.result == 'success'")

    // Every third-party action must be pinned to an exact 40-char commit SHA
    const shaRegex = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+@[0-9a-f]{40}$/
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps) {
        if (step.uses) {
          expect(step.uses, `${jobName} step '${step.name}' not SHA-pinned`).toMatch(shaRegex)
          expect(step.uses).not.toMatch(/gh-release|action-gh-release/i)
        }
      }
    }

    // Must never use signing/notarization credentials or publish releases automatically
    expect(raw).not.toMatch(/APPLE_ID|APPLE_API_KEY|CSC_LINK|WIN_CSC_LINK/i)
    expect(raw).toContain('--draft')
    expect(raw).toContain('--verify-tag')
  })

  it('2. validates packaging scripts exist and macOS Tesseract builder pins upstream SHAs cleanly', () => {
    const requiredScripts = [
      'scripts/packaging/verify-runner-environment.mjs',
      'scripts/packaging/verify-release-tag.mjs',
      'scripts/packaging/build-macos-tesseract-arm64.sh',
      'scripts/packaging/verify-electron-native-deps.mjs',
      'scripts/packaging/generate-build-manifest.mjs',
      'scripts/packaging/package-unsigned-target.mjs',
      'scripts/packaging/prepare-release-assets.mjs'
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

  it('3. verifies verifyEnvironment() reads appVersion dynamically while enforcing pinned toolchain versions', async () => {
    const { verifyEnvironment, EXPECTED_TOOLCHAIN } =
      await import('../../scripts/packaging/verify-runner-environment.mjs')
    const currentVersion = readProjectVersion()

    expect('appVersion' in EXPECTED_TOOLCHAIN).toBe(false)

    const winRes = verifyEnvironment({
      projectRoot,
      platform: 'win32',
      arch: 'x64',
      target: 'win32-x64',
      npmVersion: EXPECTED_TOOLCHAIN.npmVersion
    })
    expect(winRes.verified).toBe(true)
    expect(winRes.appVersion).toBe(currentVersion)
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

    // Simulate future valid and invalid SemVer 2.0.0 app versions without mutating package.json
    const validVersions = [
      '1.0.0',
      '1.0.1',
      '1.1.0',
      '2.0.0',
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0+build.1',
      '1.0.0-beta+build.5'
    ]
    const invalidVersions = [
      'not-a-semver',
      '01.0.0',
      '1.01.0',
      '1.0.01',
      '1.0',
      '1.0.0-',
      '1.0.0-..',
      '1.0.0-01',
      '1.0.0+'
    ]

    const tempDirs: string[] = []
    try {
      for (const version of validVersions) {
        const root = createTempProjectWithVersion(version)
        tempDirs.push(root)
        const res = verifyEnvironment({
          projectRoot: root,
          platform: 'win32',
          arch: 'x64',
          target: 'win32-x64',
          npmVersion: EXPECTED_TOOLCHAIN.npmVersion
        })
        expect(res.verified).toBe(true)
        expect(res.appVersion).toBe(version)
        expect(res.dependencies.electron).toBe('44.10.2')
      }

      for (const badVersion of invalidVersions) {
        const root = createTempProjectWithVersion(badVersion)
        tempDirs.push(root)
        expect(
          () =>
            verifyEnvironment({
              projectRoot: root,
              platform: 'win32',
              arch: 'x64',
              target: 'win32-x64',
              npmVersion: EXPECTED_TOOLCHAIN.npmVersion
            }),
          `Expected invalid SemVer '${badVersion}' to be rejected`
        ).toThrow(/Invalid or missing package\.json version/)
      }

      const badToolchainRoot = createTempProjectWithVersion('1.0.1', {
        electronOverride: '44.0.0'
      })
      tempDirs.push(badToolchainRoot)
      expect(() =>
        verifyEnvironment({
          projectRoot: badToolchainRoot,
          platform: 'win32',
          arch: 'x64',
          target: 'win32-x64',
          npmVersion: EXPECTED_TOOLCHAIN.npmVersion
        })
      ).toThrow(/Lockfile version mismatch for electron/)
    } finally {
      for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('4. verifies verifyReleaseTag() enforces package.json, package-lock.json, and semver tag parity across versions', async () => {
    const { verifyReleaseTag } = await import('../../scripts/packaging/verify-release-tag.mjs')
    const currentVersion = readProjectVersion()
    const currentTag = `v${currentVersion}`

    expect(verifyReleaseTag({ projectRoot, refType: 'branch', refName: 'main' })).toEqual({
      verified: true,
      mode: 'non-tag',
      appVersion: currentVersion,
      gitTag: null
    })

    expect(verifyReleaseTag({ projectRoot, tag: currentTag })).toEqual({
      verified: true,
      mode: 'tag',
      appVersion: currentVersion,
      gitTag: currentTag
    })

    expect(() => verifyReleaseTag({ projectRoot, tag: 'v999.0.0' })).toThrow(/does not match/)
    expect(() => verifyReleaseTag({ projectRoot, tag: currentVersion })).toThrow(
      /Invalid release tag/
    )
    expect(() => verifyReleaseTag({ projectRoot, tag: 'v1.0' })).toThrow(/Invalid release tag/)

    // Simulate future 1.0.1 release and mismatch guards in isolated temp fixtures
    const futureValid = createTempProjectWithVersion('1.0.1')
    const futureLockMismatch = createTempProjectWithVersion('1.0.1', { lockVersion: '1.0.0' })
    const futureRootMismatch = createTempProjectWithVersion('1.0.1', { lockRootVersion: '1.0.0' })
    try {
      expect(verifyReleaseTag({ projectRoot: futureValid, tag: 'v1.0.1' })).toEqual({
        verified: true,
        mode: 'tag',
        appVersion: '1.0.1',
        gitTag: 'v1.0.1'
      })
      expect(() => verifyReleaseTag({ projectRoot: futureValid, tag: 'v1.0.2' })).toThrow(
        /does not match/
      )
      expect(() => verifyReleaseTag({ projectRoot: futureLockMismatch, tag: 'v1.0.1' })).toThrow(
        /Version mismatch between package\.json/
      )
      expect(() => verifyReleaseTag({ projectRoot: futureRootMismatch, tag: 'v1.0.1' })).toThrow(
        /Version mismatch between package\.json/
      )
    } finally {
      fs.rmSync(futureValid, { recursive: true, force: true })
      fs.rmSync(futureLockMismatch, { recursive: true, force: true })
      fs.rmSync(futureRootMismatch, { recursive: true, force: true })
    }
  })

  it('5. verifies buildManifestData() and verifyManifestIntegrity() produce complete tamper-evident manifests', async () => {
    const { buildManifestData, verifyManifestIntegrity } =
      await import('../../scripts/packaging/generate-build-manifest.mjs')
    const currentVersion = readProjectVersion()

    const tmpRoot = createTempProjectWithVersion(currentVersion)
    try {
      const distDir = path.join(tmpRoot, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      const fakeDeb = path.join(distDir, `Orbit-${currentVersion}-linux-amd64.deb`)
      fs.writeFileSync(fakeDeb, Buffer.from('fake-deb-payload'))

      const manifest = buildManifestData({
        projectRoot: tmpRoot,
        target: 'linux-x64',
        artifacts: [fakeDeb],
        commitSha: '38ab6d31cd82286de6a8845848344a9a9d85b0d8',
        npmVersion: '11.19.0',
        gitTag: null,
        runnerLabel: 'ubuntu-24.04',
        linuxTesseractVersion: 'tesseract 5.3.4'
      })

      expect(manifest.candidateStatus).toBe('UNSIGNED_INTERNAL_CI_CANDIDATE')
      expect(manifest.appVersion).toBe(currentVersion)
      expect(manifest.gitTag).toBeNull()
      expect(manifest.operatingSystem).toBe('linux')
      expect(manifest.architecture).toBe('x64')
      expect(manifest.signingStatus).toBe('unsigned')
      expect(manifest.runner.runnerImageLabel).toBe('ubuntu-24.04')
      expect(manifest.buildLimitations.length).toBeGreaterThan(0)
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

  it('6. verifies tagged official release manifests (including simulated future v1.0.1) and integrity verification', async () => {
    const { buildManifestData, verifyManifestIntegrity } =
      await import('../../scripts/packaging/generate-build-manifest.mjs')
    const futureVersion = '1.0.1'
    const futureTag = 'v1.0.1'

    const tmpRoot = createTempProjectWithVersion(futureVersion)
    const prevRefType = process.env.GITHUB_REF_TYPE
    const prevRefName = process.env.GITHUB_REF_NAME
    try {
      const distDir = path.join(tmpRoot, 'dist')
      fs.mkdirSync(distDir, { recursive: true })
      const fakeExe = path.join(distDir, `Orbit-${futureVersion}-win-x64-setup.exe`)
      fs.writeFileSync(fakeExe, Buffer.from('fake-win-installer-payload'))

      const explicitTaggedManifest = buildManifestData({
        projectRoot: tmpRoot,
        target: 'win32-x64',
        artifacts: [fakeExe],
        commitSha: '9e06f9d7b03c807db4fab27f793161afbf69f2f6',
        npmVersion: '11.19.0',
        gitTag: futureTag,
        runnerLabel: 'windows-2025'
      })

      expect(explicitTaggedManifest.candidateStatus).toBe('OFFICIAL_RELEASE_CANDIDATE_UNSIGNED')
      expect(explicitTaggedManifest.appVersion).toBe(futureVersion)
      expect(explicitTaggedManifest.gitTag).toBe(futureTag)
      expect(explicitTaggedManifest.operatingSystem).toBe('win32')
      expect(explicitTaggedManifest.architecture).toBe('x64')
      expect(explicitTaggedManifest.signingStatus).toBe('unsigned')

      const explicitManifestPath = path.join(distDir, 'build-manifest-win32-x64.json')
      fs.writeFileSync(explicitManifestPath, JSON.stringify(explicitTaggedManifest, null, 2))
      expect(verifyManifestIntegrity(explicitManifestPath, tmpRoot)).toEqual({
        verified: true,
        count: 1
      })

      // Also verify tag-triggered CI environment inheritance when gitTag is omitted
      process.env.GITHUB_REF_TYPE = 'tag'
      process.env.GITHUB_REF_NAME = futureTag
      const envTaggedManifest = buildManifestData({
        projectRoot: tmpRoot,
        target: 'win32-x64',
        artifacts: [fakeExe],
        commitSha: '9e06f9d7b03c807db4fab27f793161afbf69f2f6',
        npmVersion: '11.19.0',
        runnerLabel: 'windows-2025'
      })
      expect(envTaggedManifest.candidateStatus).toBe('OFFICIAL_RELEASE_CANDIDATE_UNSIGNED')
      expect(envTaggedManifest.appVersion).toBe(futureVersion)
      expect(envTaggedManifest.gitTag).toBe(futureTag)

      const envManifestPath = path.join(distDir, 'build-manifest-env-win32-x64.json')
      fs.writeFileSync(envManifestPath, JSON.stringify(envTaggedManifest, null, 2))
      expect(verifyManifestIntegrity(envManifestPath, tmpRoot)).toEqual({
        verified: true,
        count: 1
      })
    } finally {
      if (prevRefType === undefined) delete process.env.GITHUB_REF_TYPE
      else process.env.GITHUB_REF_TYPE = prevRefType
      if (prevRefName === undefined) delete process.env.GITHUB_REF_NAME
      else process.env.GITHUB_REF_NAME = prevRefName
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('7. verifies prepareReleaseAssets() validates bundles for future versions, excludes SHA256SUMS.txt, and handles optional macOS cleanly', async () => {
    const { buildManifestData } =
      await import('../../scripts/packaging/generate-build-manifest.mjs')
    const { prepareReleaseAssets } =
      await import('../../scripts/packaging/prepare-release-assets.mjs')
    const simulatedVersion = '1.0.1'
    const simulatedTag = 'v1.0.1'

    const tmpRoot = createTempProjectWithVersion(simulatedVersion)
    try {
      const commitSha = '38ab6d31cd82286de6a8845848344a9a9d85b0d8'
      const artifactsDir = path.join(tmpRoot, 'downloaded-artifacts')
      const outWithMac = path.join(tmpRoot, 'release-with-mac')
      const outWithoutMac = path.join(tmpRoot, 'release-without-mac')

      const setupBundle = (
        subDir: string,
        target: string,
        filename: string,
        runnerLabel: string
      ): void => {
        const dir = path.join(artifactsDir, subDir)
        fs.mkdirSync(dir, { recursive: true })
        const filePath = path.join(dir, filename)
        fs.writeFileSync(filePath, Buffer.from(`payload-${target}`))
        const manifest = buildManifestData({
          projectRoot: tmpRoot,
          target,
          artifacts: [filePath],
          commitSha,
          npmVersion: '11.19.0',
          gitTag: simulatedTag,
          runnerLabel
        })
        fs.writeFileSync(
          path.join(dir, `build-manifest-${target}.json`),
          JSON.stringify(manifest, null, 2)
        )
      }

      setupBundle(
        'windows',
        'win32-x64',
        `Orbit-${simulatedVersion}-win-x64-setup.exe`,
        'windows-2025'
      )
      setupBundle('linux', 'linux-x64', `Orbit-${simulatedVersion}-linux-amd64.deb`, 'ubuntu-24.04')
      setupBundle('macos', 'darwin-arm64', `Orbit-${simulatedVersion}-mac-arm64.dmg`, 'macos-15')

      const resWithMac = prepareReleaseAssets({
        artifactsDir,
        outDir: outWithMac,
        version: simulatedVersion,
        commitSha,
        gitTag: simulatedTag,
        macosResult: 'success'
      })
      expect(resWithMac.macosIncluded).toBe(true)
      expect(resWithMac.assetFiles).toContain(`Orbit-${simulatedVersion}-win-x64-setup.exe`)
      expect(resWithMac.assetFiles).toContain(`Orbit-${simulatedVersion}-linux-amd64.deb`)
      expect(resWithMac.assetFiles).toContain(`Orbit-${simulatedVersion}-mac-arm64.dmg`)

      const sumsWithMac = fs.readFileSync(path.join(outWithMac, 'SHA256SUMS.txt'), 'utf8')
      expect(sumsWithMac).not.toContain('SHA256SUMS.txt')
      expect(sumsWithMac).toContain(`Orbit-${simulatedVersion}-win-x64-setup.exe`)
      expect(sumsWithMac).toContain(`Orbit-${simulatedVersion}-linux-amd64.deb`)
      expect(sumsWithMac).toContain(`Orbit-${simulatedVersion}-mac-arm64.dmg`)

      const notesWithMac = fs.readFileSync(path.join(outWithMac, 'RELEASE_NOTES.md'), 'utf8')
      expect(notesWithMac).toContain(`# Orbit ${simulatedTag}`)
      expect(notesWithMac).toContain('SmartScreen')
      expect(notesWithMac).toContain('Unsigned')
      expect(notesWithMac).toContain('Gatekeeper')
      expect(notesWithMac).toContain('Ubuntu 24.04 LTS')

      // Optional macOS failure must not block Windows/Linux release and must not claim macOS availability
      const resWithoutMac = prepareReleaseAssets({
        artifactsDir,
        outDir: outWithoutMac,
        version: simulatedVersion,
        commitSha,
        gitTag: simulatedTag,
        macosResult: 'failure'
      })
      expect(resWithoutMac.macosIncluded).toBe(false)
      expect(resWithoutMac.assetFiles).not.toContain(`Orbit-${simulatedVersion}-mac-arm64.dmg`)
      const notesWithoutMac = fs.readFileSync(path.join(outWithoutMac, 'RELEASE_NOTES.md'), 'utf8')
      expect(notesWithoutMac).toContain('Unavailable for this build')
      expect(notesWithoutMac).not.toContain(`Orbit-${simulatedVersion}-mac-arm64.dmg`)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
