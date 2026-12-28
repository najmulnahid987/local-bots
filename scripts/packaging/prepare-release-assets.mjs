#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * Validates downloaded platform CI artifacts, computes unified SHA256SUMS.txt,
 * and generates release notes with accurate signing, dependency, and preview disclosures.
 *
 * Usage:
 *   node scripts/packaging/prepare-release-assets.mjs \
 *     --artifacts-dir=downloaded-artifacts \
 *     --out-dir=release-assets \
 *     --version=1.0.0 \
 *     --commit=<sha> \
 *     --macos-result=success \
 *     [--tag=v1.0.0]
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath)
  return {
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex')
  }
}

function findSingleFile(rootDir, predicate) {
  if (!fs.existsSync(rootDir)) return null
  const matches = []
  const stack = [rootDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile() && predicate(entry.name, full)) {
        matches.push(full)
      }
    }
  }
  if (matches.length > 1) {
    throw new Error(`Ambiguous release artifact match in ${rootDir}: ${matches.join(', ')}`)
  }
  return matches[0] ?? null
}

function validatePlatformBundle({
  dir,
  target,
  installerName,
  manifestName,
  expectedVersion,
  expectedCommit
}) {
  const installerPath = findSingleFile(dir, (name) => name === installerName)
  const manifestPath = findSingleFile(dir, (name) => name === manifestName)

  if (!installerPath) {
    throw new Error(`Missing ${target} installer '${installerName}' under ${dir}`)
  }
  if (!manifestPath) {
    throw new Error(`Missing ${target} build manifest '${manifestName}' under ${dir}`)
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.target !== target) {
    throw new Error(
      `Manifest target mismatch in ${manifestName}: expected ${target}, got ${manifest.target}`
    )
  }
  if (expectedVersion && manifest.appVersion !== expectedVersion) {
    throw new Error(
      `Manifest appVersion mismatch in ${manifestName}: expected ${expectedVersion}, got ${manifest.appVersion}`
    )
  }
  if (expectedCommit && manifest.sourceCommitSha !== expectedCommit) {
    throw new Error(
      `Manifest sourceCommitSha mismatch in ${manifestName}: expected ${expectedCommit}, got ${manifest.sourceCommitSha}`
    )
  }

  const actualDigest = sha256File(installerPath)
  if (actualDigest.sizeBytes <= 0) {
    throw new Error(`Installer ${installerName} is empty (0 bytes).`)
  }
  const recordedArtifact = manifest.artifacts?.find((a) => a.filename === installerName)
  if (!recordedArtifact) {
    throw new Error(`Manifest ${manifestName} does not list ${installerName}.`)
  }
  if (
    recordedArtifact.sha256 !== actualDigest.sha256 ||
    recordedArtifact.sizeBytes !== actualDigest.sizeBytes
  ) {
    throw new Error(
      `Checksum mismatch for ${installerName}: manifest=${recordedArtifact.sha256} (${recordedArtifact.sizeBytes}B), disk=${actualDigest.sha256} (${actualDigest.sizeBytes}B)`
    )
  }

  return {
    target,
    installerPath,
    installerName,
    installerSha256: actualDigest.sha256,
    installerSizeBytes: actualDigest.sizeBytes,
    manifestPath,
    manifestName,
    manifest
  }
}

export function buildReleaseNotes({
  version,
  gitTag,
  commitSha,
  windowsBundle,
  linuxBundle,
  macosBundle,
  macosResult
}) {
  const headingVersion = gitTag || `v${version}`
  const macosSection = macosBundle
    ? [
        `- **Artifact:** \`${macosBundle.installerName}\` (${macosBundle.installerSizeBytes.toLocaleString('en-US')} bytes)`,
        `- **Build Manifest:** \`${macosBundle.manifestName}\``,
        `- **Target & Runner:** Apple Silicon (\`darwin-arm64\`), built on \`${macosBundle.manifest?.runner?.runnerImageLabel ?? 'macos-15'}\``,
        '- **Status:** **Experimental Preview — Unsigned and Unnotarized**',
        '- **Gatekeeper Notice:** Because this preview `.dmg` is not signed with an Apple Developer ID certificate or notarized by Apple, macOS Gatekeeper will warn or block launch by default until explicitly permitted by the user. Keychain ACL continuity across upgrades is unverified without Developer ID signing.'
      ].join('\n')
    : [
        `- **Status:** **Unavailable for this build** (optional \`macos-arm64\` job result: \`${macosResult ?? 'not-run'}\`).`,
        '- No macOS `.dmg` or macOS manifest is included in this release asset set.'
      ].join('\n')

  return `# Orbit ${headingVersion}

- **Version:** \`${version}\`
- **Source Commit:** \`${commitSha}\`
- **Tag:** \`${gitTag ?? 'validation-only (no tag)'}\`

> **Verification Note:** Automated CI checks verify compilation, linting, test suites, native ABI 149 modules (\`better-sqlite3\` FTS5 and \`@napi-rs/canvas\`), and packaged OCR resources during the build. Automated CI build success does not replace manual clean-machine installation or live provider verification.

---

## Downloads & Platform Notes

### Windows x64 (Primary Release Platform)
- **Installer:** \`${windowsBundle.installerName}\` (${windowsBundle.installerSizeBytes.toLocaleString('en-US')} bytes)
- **Build Manifest:** \`${windowsBundle.manifestName}\`
- **Runner:** \`${windowsBundle.manifest?.runner?.runnerImageLabel ?? 'windows-2025'}\`
- **Signing Status:** **Unsigned (No Authenticode signature)**
- **Windows SmartScreen Notice:** Windows Defender SmartScreen may display an *"Unknown publisher"* warning during download or installation because the NSIS installer is unsigned. Verify the SHA-256 checksum against \`SHA256SUMS.txt\` before running.

### Linux x64 (Supported Release Target)
- **Package:** \`${linuxBundle.installerName}\` (${linuxBundle.installerSizeBytes.toLocaleString('en-US')} bytes)
- **Build Manifest:** \`${linuxBundle.manifestName}\`
- **Tested Distribution:** Ubuntu 24.04 LTS (\`x64\` / \`amd64\`, \`glibc\`) in GitHub Actions (\`${linuxBundle.manifest?.runner?.runnerImageLabel ?? 'ubuntu-24.04'}\`)
- **Required Dependencies:** \`libgtk-3-0\`, \`libnotify4\`, \`libnss3\`, \`libxss1\`, \`libxtst6\`, \`xdg-utils\`, \`libatspi2.0-0\`, \`libuuid1\`, \`libsecret-1-0\`, \`tesseract-ocr\`, \`tesseract-ocr-eng\`, \`tesseract-ocr-ben\`
- **Keyring Note:** Cloud BYOK API key storage requires an unlocked GNOME Keyring (\`libsecret\`) or KDE Wallet desktop session. Orbit rejects insecure plaintext fallback (\`basic_text\`). Local Ollama inference remains usable without a keyring.

### macOS Apple Silicon (Experimental Preview)
${macosSection}

---

## Checksum Verification (\`SHA256SUMS.txt\`)

Verify downloaded files against \`SHA256SUMS.txt\` (which covers all installers and build manifests, excluding itself):

\`\`\`bash
# Linux / macOS
sha256sum -c SHA256SUMS.txt
\`\`\`

\`\`\`powershell
# Windows PowerShell
Get-FileHash .\\${windowsBundle.installerName} -Algorithm SHA256
\`\`\`
`
}

export function prepareReleaseAssets(options) {
  const artifactsDir = path.resolve(options.artifactsDir)
  const outDir = path.resolve(options.outDir)
  const version = options.version
  const commitSha = options.commitSha
  const gitTag = options.gitTag ?? null
  const macosResult = options.macosResult ?? 'skipped'

  if (!version) throw new Error('Missing --version.')
  if (!commitSha) throw new Error('Missing --commit.')

  const windowsBundle = validatePlatformBundle({
    dir: path.join(artifactsDir, 'windows'),
    target: 'win32-x64',
    installerName: `Orbit-${version}-win-x64-setup.exe`,
    manifestName: 'build-manifest-win32-x64.json',
    expectedVersion: version,
    expectedCommit: commitSha
  })

  const linuxBundle = validatePlatformBundle({
    dir: path.join(artifactsDir, 'linux'),
    target: 'linux-x64',
    installerName: `Orbit-${version}-linux-amd64.deb`,
    manifestName: 'build-manifest-linux-x64.json',
    expectedVersion: version,
    expectedCommit: commitSha
  })

  let macosBundle = null
  if (macosResult === 'success') {
    macosBundle = validatePlatformBundle({
      dir: path.join(artifactsDir, 'macos'),
      target: 'darwin-arm64',
      installerName: `Orbit-${version}-mac-arm64.dmg`,
      manifestName: 'build-manifest-darwin-arm64.json',
      expectedVersion: version,
      expectedCommit: commitSha
    })
  }

  fs.mkdirSync(outDir, { recursive: true })

  const releaseAssetPaths = []
  const bundles = [windowsBundle, linuxBundle, ...(macosBundle ? [macosBundle] : [])]
  for (const bundle of bundles) {
    const destInstaller = path.join(outDir, bundle.installerName)
    const destManifest = path.join(outDir, bundle.manifestName)
    fs.copyFileSync(bundle.installerPath, destInstaller)
    fs.copyFileSync(bundle.manifestPath, destManifest)
    releaseAssetPaths.push(destInstaller, destManifest)
  }

  const checksumLines = []
  for (const filePath of releaseAssetPaths) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Expected staged release asset missing: ${filePath}`)
    }
    const { sha256, sizeBytes } = sha256File(filePath)
    if (sizeBytes <= 0) {
      throw new Error(`Staged release asset is empty: ${filePath}`)
    }
    checksumLines.push(`${sha256}  ${path.basename(filePath)}`)
  }

  const checksumsPath = path.join(outDir, 'SHA256SUMS.txt')
  fs.writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`)

  // Verify every listed asset in SHA256SUMS.txt exists and excludes SHA256SUMS.txt itself
  const writtenLines = fs.readFileSync(checksumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean)
  for (const line of writtenLines) {
    const [expectedHash, fileName] = line.split(/\s{2,}/)
    if (fileName === 'SHA256SUMS.txt') {
      throw new Error('SHA256SUMS.txt must not include itself.')
    }
    const targetFile = path.join(outDir, fileName)
    if (!fs.existsSync(targetFile)) {
      throw new Error(`SHA256SUMS.txt references missing file: ${fileName}`)
    }
    const actual = sha256File(targetFile)
    if (actual.sha256 !== expectedHash) {
      throw new Error(`SHA256SUMS.txt self-verification mismatch for ${fileName}`)
    }
  }

  const releaseNotesPath = path.join(outDir, 'RELEASE_NOTES.md')
  const releaseNotes = buildReleaseNotes({
    version,
    gitTag,
    commitSha,
    windowsBundle,
    linuxBundle,
    macosBundle,
    macosResult
  })
  fs.writeFileSync(releaseNotesPath, releaseNotes)

  return {
    version,
    commitSha,
    gitTag,
    macosIncluded: Boolean(macosBundle),
    macosResult,
    assetFiles: releaseAssetPaths.map((p) => path.basename(p)),
    checksumsFile: 'SHA256SUMS.txt',
    releaseNotesFile: 'RELEASE_NOTES.md'
  }
}

function parseArgs(argv) {
  const opts = {}
  for (const arg of argv) {
    if (arg.startsWith('--artifacts-dir=')) opts.artifactsDir = arg.slice('--artifacts-dir='.length)
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length)
    else if (arg.startsWith('--version=')) opts.version = arg.slice('--version='.length)
    else if (arg.startsWith('--commit=')) opts.commitSha = arg.slice('--commit='.length)
    else if (arg.startsWith('--tag=')) opts.gitTag = arg.slice('--tag='.length) || null
    else if (arg.startsWith('--macos-result='))
      opts.macosResult = arg.slice('--macos-result='.length)
  }
  return opts
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const summary = prepareReleaseAssets(opts)
    console.log(JSON.stringify(summary, null, 2))
  } catch (err) {
    console.error(`[prepare-release-assets] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
