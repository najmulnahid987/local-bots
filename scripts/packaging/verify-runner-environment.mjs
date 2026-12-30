#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * Verifies CI/build host OS, CPU architecture, libc (glibc on Linux),
 * Node.js / npm versions, and pinned core Electron/native dependency versions.
 *
 * Usage:
 *   node scripts/packaging/verify-runner-environment.mjs --target=darwin-arm64
 *   node scripts/packaging/verify-runner-environment.mjs --target=linux-x64
 */
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Strict SemVer 2.0.0 pattern matching src/main/documents/document-settings.ts (SEMVER_REGEX).
// Kept inline here because CI executes this script before `npm ci`.
export const SEMVER_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

export const EXPECTED_TOOLCHAIN = {
  nodeVersion: '24.21.0',
  npmVersion: '11.19.0',
  electronVersion: '44.10.2',
  electronBuilderVersion: '26.18.0',
  betterSqlite3Version: '13.0.3',
  napiRsCanvasVersion: '1.1.1'
}

export function verifyEnvironment(options = {}) {
  const projectRoot = options.projectRoot ?? process.cwd()
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const target = options.target ?? `${platform}-${arch}`
  const reportHeader = options.reportHeader ?? process.report?.getReport?.()?.header

  if (target !== 'darwin-arm64' && target !== 'linux-x64' && target !== 'win32-x64') {
    throw new Error(
      `Unsupported packaging target '${target}'. Expected 'darwin-arm64', 'linux-x64', or 'win32-x64'.`
    )
  }

  const [expectedOs, expectedArch] = target.split('-')
  if (platform !== expectedOs || arch !== expectedArch) {
    throw new Error(
      `Runner mismatch: target '${target}' requires ${expectedOs}/${expectedArch}, but host reported ${platform}/${arch}. Do not substitute architectures.`
    )
  }

  if (target === 'linux-x64') {
    const glibcVersion = reportHeader?.glibcVersionRuntime
    if (!glibcVersion) {
      throw new Error(
        'Linux x64 glibc runtime not detected (possible musl environment). Orbit targets Linux x64 glibc.'
      )
    }
  }

  const pkgJsonPath = path.join(projectRoot, 'package.json')
  const lockPath = path.join(projectRoot, 'package-lock.json')
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
  const lockJson = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

  const rawAppVersion = typeof pkgJson.version === 'string' ? pkgJson.version.trim() : ''
  if (!SEMVER_VERSION_PATTERN.test(rawAppVersion)) {
    throw new Error(
      `Invalid or missing package.json version '${pkgJson.version ?? ''}'. Expected semantic version '<major>.<minor>.<patch>'.`
    )
  }

  const installedChecks = [
    ['electron', 'node_modules/electron', EXPECTED_TOOLCHAIN.electronVersion],
    [
      'electron-builder',
      'node_modules/electron-builder',
      EXPECTED_TOOLCHAIN.electronBuilderVersion
    ],
    ['better-sqlite3', 'node_modules/better-sqlite3', EXPECTED_TOOLCHAIN.betterSqlite3Version],
    ['@napi-rs/canvas', 'node_modules/@napi-rs/canvas', EXPECTED_TOOLCHAIN.napiRsCanvasVersion]
  ]

  const recordedVersions = {}
  for (const [name, lockKey, expected] of installedChecks) {
    const actual = lockJson.packages?.[lockKey]?.version
    if (actual !== expected) {
      throw new Error(
        `Lockfile version mismatch for ${name}: expected ${expected}, found ${actual ?? 'missing'}.`
      )
    }
    recordedVersions[name] = actual
  }

  const nodeVersion = (options.nodeVersion ?? process.versions.node).replace(/^v/, '')
  const npmVersion =
    options.npmVersion ??
    execSync('npm -v', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

  return {
    verified: true,
    target,
    platform,
    arch,
    glibcVersion: target === 'linux-x64' ? reportHeader?.glibcVersionRuntime : undefined,
    nodeVersion,
    npmVersion,
    appVersion: rawAppVersion,
    dependencies: recordedVersions
  }
}

function parseTargetArg(argv) {
  const arg = argv.find((item) => item.startsWith('--target='))
  return arg ? arg.slice('--target='.length).trim() : undefined
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const target = parseTargetArg(process.argv.slice(2))
    const summary = verifyEnvironment({ target })
    console.log(JSON.stringify(summary, null, 2))
  } catch (err) {
    console.error(`[verify-runner-environment] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
