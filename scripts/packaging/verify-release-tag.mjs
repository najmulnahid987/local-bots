#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * Validates release tag format and verifies that package.json, package-lock.json,
 * and an optional pushed Git tag share the exact same semantic version.
 *
 * Usage:
 *   node scripts/packaging/verify-release-tag.mjs
 *   node scripts/packaging/verify-release-tag.mjs --tag=v1.0.0
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SEMVER_TAG_PATTERN = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/

export function verifyReleaseTag(options = {}) {
  const projectRoot = options.projectRoot ?? process.cwd()
  const pkgPath = path.join(projectRoot, 'package.json')
  const lockPath = path.join(projectRoot, 'package-lock.json')

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

  const pkgVersion = pkg.version
  const lockVersion = lock.version
  const lockRootVersion = lock.packages?.['']?.version

  if (typeof pkgVersion !== 'string' || pkgVersion.trim().length === 0) {
    throw new Error('package.json is missing a valid version field.')
  }
  if (lockVersion !== pkgVersion || lockRootVersion !== pkgVersion) {
    throw new Error(
      `Version mismatch between package.json (${pkgVersion}) and package-lock.json (version=${lockVersion ?? 'missing'}, root=${lockRootVersion ?? 'missing'}).`
    )
  }

  const refType = options.refType ?? process.env.GITHUB_REF_TYPE
  const refName = options.refName ?? process.env.GITHUB_REF_NAME
  const rawTag = options.tag ?? (refType === 'tag' ? refName : undefined)

  if (!rawTag) {
    return {
      verified: true,
      mode: 'non-tag',
      appVersion: pkgVersion,
      gitTag: null
    }
  }

  const match = SEMVER_TAG_PATTERN.exec(rawTag.trim())
  if (!match) {
    throw new Error(
      `Invalid release tag '${rawTag}'. Expected semantic tag format 'v<major>.<minor>.<patch>' (optional prerelease suffix).`
    )
  }

  const tagVersion = match[1]
  if (tagVersion !== pkgVersion) {
    throw new Error(
      `Release tag '${rawTag}' (version ${tagVersion}) does not match package.json/package-lock.json version '${pkgVersion}'.`
    )
  }

  return {
    verified: true,
    mode: 'tag',
    appVersion: pkgVersion,
    gitTag: rawTag.trim()
  }
}

function parseArgs(argv) {
  const opts = {}
  for (const arg of argv) {
    if (arg.startsWith('--tag=')) opts.tag = arg.slice('--tag='.length)
    else if (arg.startsWith('--project-root='))
      opts.projectRoot = arg.slice('--project-root='.length)
  }
  return opts
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const result = verifyReleaseTag(opts)
    if (process.env.GITHUB_OUTPUT) {
      const lines = [
        `app_version=${result.appVersion}`,
        `git_tag=${result.gitTag ?? ''}`,
        `is_tag=${result.mode === 'tag' ? 'true' : 'false'}`
      ]
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
    }
    console.log(JSON.stringify(result, null, 2))
  } catch (err) {
    console.error(`[verify-release-tag] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
