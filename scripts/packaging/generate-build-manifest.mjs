#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * Generates and verifies SHA-256 checksums and build provenance manifests
 * for cross-platform Orbit CI and release packaging artifacts.
 *
 * Usage:
 *   node scripts/packaging/generate-build-manifest.mjs --target=win32-x64 --artifact=dist/Orbit-1.0.0-win-x64-setup.exe
 *   node scripts/packaging/generate-build-manifest.mjs --target=darwin-arm64 --artifact=dist/Orbit-1.0.0-mac-arm64.dmg
 *   node scripts/packaging/generate-build-manifest.mjs --target=linux-x64 --artifact=dist/Orbit-1.0.0-linux-amd64.deb
 *   node scripts/packaging/generate-build-manifest.mjs --verify=dist/build-manifest-win32-x64.json
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const TARGET_LIMITATIONS = {
  'win32-x64': [
    'Unsigned Windows NSIS installer (no Authenticode signature); Windows Defender SmartScreen unknown-publisher warnings may appear.',
    'Automated CI packaging verifies bundles, native ABI 149 modules, and packaged Tesseract OCR execution; clean-VM GUI installation requires separate verification.'
  ],
  'linux-x64': [
    'Unsigned Debian (.deb) package targeting Linux x64 (Ubuntu 24.04 LTS glibc 2.39+ verified in CI).',
    'Cloud BYOK API keys require an active desktop Secret Service (GNOME Keyring / libsecret) or KDE Wallet session; local Ollama remains usable without a keyring.',
    'Relies on system apt dependencies declared in control metadata: tesseract-ocr, tesseract-ocr-eng, tesseract-ocr-ben, and libsecret-1-0.'
  ],
  'darwin-arm64': [
    'Experimental Apple Silicon (arm64) preview build only.',
    'Unsigned and unnotarized (.dmg / .app); macOS Gatekeeper blocks launch by default without explicit user security approval.',
    'macOS Keychain ACL continuity across app updates cannot be guaranteed without Developer ID signing.'
  ]
}

export function computeFileSha256(filePath) {
  const buf = fs.readFileSync(filePath)
  return {
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex')
  }
}

function getDefaultRunnerLabel(target) {
  if (target === 'win32-x64') return 'windows-2025'
  if (target === 'linux-x64') return 'ubuntu-24.04'
  if (target === 'darwin-arm64') return 'macos-15'
  return null
}

function getTargetMeta(target) {
  if (target === 'win32-x64') {
    return {
      operatingSystem: 'win32',
      architecture: 'x64',
      signingStatus: 'unsigned'
    }
  }
  if (target === 'linux-x64') {
    return {
      operatingSystem: 'linux',
      architecture: 'x64',
      signingStatus: 'unsigned'
    }
  }
  if (target === 'darwin-arm64') {
    return {
      operatingSystem: 'darwin',
      architecture: 'arm64',
      signingStatus: 'unsigned-unnotarized'
    }
  }
  return {
    operatingSystem: process.platform,
    architecture: process.arch,
    signingStatus: 'unsigned'
  }
}

export function buildManifestData(options) {
  const projectRoot = options.projectRoot ?? process.cwd()
  const target = options.target
  const artifactPaths = Array.isArray(options.artifacts) ? options.artifacts : [options.artifact]

  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  const lock = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package-lock.json'), 'utf8'))

  const commitSha =
    options.commitSha ??
    process.env.GITHUB_SHA ??
    execSync('git rev-parse HEAD', { cwd: projectRoot, encoding: 'utf8' }).trim()

  const npmVersion =
    options.npmVersion ?? execSync('npm -v', { cwd: projectRoot, encoding: 'utf8' }).trim()

  const gitTag =
    options.gitTag !== undefined
      ? options.gitTag
      : process.env.GITHUB_REF_TYPE === 'tag'
        ? (process.env.GITHUB_REF_NAME ?? null)
        : null

  const runnerLabel =
    options.runnerLabel ??
    process.env.ORBIT_RUNNER_IMAGE ??
    (process.env.GITHUB_ACTIONS === 'true' ? getDefaultRunnerLabel(target) : 'local-workstation')

  const targetMeta = getTargetMeta(target)

  let tesseractProvenance
  if (target === 'win32-x64') {
    const manifestPath = path.join(projectRoot, 'resources/bin/tesseract/manifest.json')
    tesseractProvenance = fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : { target: 'win32-x64', strategy: 'bundled-win32' }
  } else if (target === 'darwin-arm64') {
    const manifestPath = path.join(
      projectRoot,
      'resources/bin/tesseract/darwin-arm64/manifest.json'
    )
    tesseractProvenance = fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : { target: 'darwin-arm64', version: 'pending-native-build' }
  } else if (target === 'linux-x64') {
    tesseractProvenance = {
      target: 'linux-x64',
      strategy: 'debian-apt-depends',
      packages: ['tesseract-ocr', 'tesseract-ocr-eng', 'tesseract-ocr-ben'],
      version: options.linuxTesseractVersion ?? 'ubuntu-24.04-system-package'
    }
  } else {
    tesseractProvenance = { target }
  }

  const artifacts = artifactPaths.map((artPath) => {
    const absPath = path.resolve(projectRoot, artPath)
    if (!fs.existsSync(absPath)) {
      throw new Error(`Artifact not found: ${absPath}`)
    }
    const digest = computeFileSha256(absPath)
    if (digest.sizeBytes <= 0) {
      throw new Error(`Artifact has zero size: ${absPath}`)
    }
    return {
      filename: path.basename(absPath),
      relativePath: path.relative(projectRoot, absPath).replace(/\\/g, '/'),
      sha256: digest.sha256,
      sizeBytes: digest.sizeBytes,
      signed: false,
      notarized: false,
      signingStatus: targetMeta.signingStatus
    }
  })

  return {
    schemaVersion: '1.0',
    candidateStatus: gitTag
      ? 'OFFICIAL_RELEASE_CANDIDATE_UNSIGNED'
      : 'UNSIGNED_INTERNAL_CI_CANDIDATE',
    target,
    appVersion: pkg.version,
    sourceCommitSha: commitSha,
    gitTag,
    operatingSystem: targetMeta.operatingSystem,
    architecture: targetMeta.architecture,
    signingStatus: targetMeta.signingStatus,
    buildLimitations: TARGET_LIMITATIONS[target] ?? [],
    ciRun: {
      provider: process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local',
      runId: process.env.GITHUB_RUN_ID ?? null,
      runNumber: process.env.GITHUB_RUN_NUMBER ?? null,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
      workflow: process.env.GITHUB_WORKFLOW ?? null,
      ref: process.env.GITHUB_REF ?? null
    },
    runner: {
      os: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      runnerImageLabel: runnerLabel,
      githubRunnerOs: process.env.RUNNER_OS ?? null,
      githubRunnerArch: process.env.RUNNER_ARCH ?? null
    },
    toolchain: {
      node: process.versions.node,
      npm: npmVersion,
      electron: lock.packages?.['node_modules/electron']?.version ?? null,
      electronBuilder: lock.packages?.['node_modules/electron-builder']?.version ?? null
    },
    nativeDependencies: {
      'better-sqlite3': lock.packages?.['node_modules/better-sqlite3']?.version ?? null,
      '@napi-rs/canvas': lock.packages?.['node_modules/@napi-rs/canvas']?.version ?? null,
      tesseract: tesseractProvenance
    },
    artifacts,
    generatedAt: new Date().toISOString()
  }
}

export function verifyManifestIntegrity(manifestPath, baseRoot) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const root = baseRoot ?? path.dirname(path.dirname(manifestPath))
  for (const item of manifest.artifacts ?? []) {
    const candidateByRel = path.resolve(root, item.relativePath)
    const candidateByName = path.resolve(path.dirname(manifestPath), item.filename)
    const candidate = fs.existsSync(candidateByRel) ? candidateByRel : candidateByName
    if (!fs.existsSync(candidate)) {
      throw new Error(`Manifest artifact missing on disk: ${candidateByRel}`)
    }
    const actual = computeFileSha256(candidate)
    if (actual.sha256 !== item.sha256 || actual.sizeBytes !== item.sizeBytes) {
      throw new Error(
        `Checksum mismatch for ${item.filename}: expected ${item.sha256} (${item.sizeBytes}B), got ${actual.sha256} (${actual.sizeBytes}B).`
      )
    }
  }
  return { verified: true, count: manifest.artifacts?.length ?? 0 }
}

function parseArgs(argv) {
  const opts = { artifacts: [] }
  for (const arg of argv) {
    if (arg.startsWith('--target=')) opts.target = arg.slice('--target='.length)
    else if (arg.startsWith('--artifact=')) opts.artifacts.push(arg.slice('--artifact='.length))
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length)
    else if (arg.startsWith('--tesseract-version='))
      opts.linuxTesseractVersion = arg.slice('--tesseract-version='.length)
    else if (arg.startsWith('--runner-label='))
      opts.runnerLabel = arg.slice('--runner-label='.length)
    else if (arg.startsWith('--tag=')) opts.gitTag = arg.slice('--tag='.length) || null
    else if (arg.startsWith('--verify=')) opts.verifyPath = arg.slice('--verify='.length)
  }
  return opts
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.verifyPath) {
      const res = verifyManifestIntegrity(path.resolve(opts.verifyPath))
      console.log(JSON.stringify(res, null, 2))
    } else {
      if (!opts.target || opts.artifacts.length === 0) {
        throw new Error(
          'Specify --target=<win32-x64|darwin-arm64|linux-x64> and --artifact=<path>.'
        )
      }
      const outDir = path.resolve(opts.outDir ?? 'dist')
      fs.mkdirSync(outDir, { recursive: true })
      const manifest = buildManifestData(opts)
      for (const item of manifest.artifacts) {
        fs.writeFileSync(
          path.join(outDir, `${item.filename}.sha256`),
          `${item.sha256}  ${item.filename}\n`
        )
      }
      const manifestOut = path.join(outDir, `build-manifest-${opts.target}.json`)
      fs.writeFileSync(manifestOut, JSON.stringify(manifest, null, 2) + '\n')
      console.log(`Wrote build manifest: ${manifestOut}`)
    }
  } catch (err) {
    console.error(`[generate-build-manifest] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
