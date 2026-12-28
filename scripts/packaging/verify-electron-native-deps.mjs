#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * Verifies that packaged macOS (.app) or Linux (.deb) native Electron dependencies match
 * the target OS/architecture, exclude Windows binaries, and load cleanly inside the
 * packaged Electron runtime (Node-API / Electron 44 ABI).
 *
 * Usage:
 *   node scripts/packaging/verify-electron-native-deps.mjs --target=darwin-arm64 --app-dir="dist/mac-arm64/Orbit.app"
 *   node scripts/packaging/verify-electron-native-deps.mjs --target=linux-x64 --deb="dist/Orbit-1.0.0-linux-x64.deb"
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

function walkFiles(dirPath, results = []) {
  if (!fs.existsSync(dirPath)) return results
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, results)
    } else if (entry.isFile()) {
      results.push(fullPath)
    }
  }
  return results
}

function parseArgs(argv) {
  const opts = {}
  for (const arg of argv) {
    if (arg.startsWith('--target=')) opts.target = arg.slice('--target='.length)
    else if (arg.startsWith('--app-dir=')) opts.appDir = arg.slice('--app-dir='.length)
    else if (arg.startsWith('--deb=')) opts.debPath = arg.slice('--deb='.length)
  }
  return opts
}

function verifyNativeModulesInsideElectron(electronBin, unpackedRoot, expectedTarget) {
  const probeScript = `
    const path = require('node:path');
    const sqlitePath = path.join(${JSON.stringify(unpackedRoot)}, 'node_modules', 'better-sqlite3');
    const canvasPath = path.join(${JSON.stringify(unpackedRoot)}, 'node_modules', '@napi-rs', 'canvas');
    const Database = require(sqlitePath);
    const db = new Database(':memory:');
    db.exec('CREATE VIRTUAL TABLE t_fts USING fts5(body)');
    db.prepare('INSERT INTO t_fts(body) VALUES (?)').run('Orbit native FTS5 check');
    const row = db.prepare('SELECT body FROM t_fts WHERE t_fts MATCH ?').get('Orbit');
    if (!row || !row.body.includes('Orbit')) throw new Error('better-sqlite3 FTS5 check failed');
    const { createCanvas } = require(canvasPath);
    const canvas = createCanvas(64, 32);
    const png = canvas.toBuffer('image/png');
    if (!png || png.length < 16) throw new Error('@napi-rs/canvas PNG check failed');
    console.log(JSON.stringify({
      electron: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      abi: process.versions.modules,
      expectedTarget: ${JSON.stringify(expectedTarget)},
      sqliteFts5Ok: true,
      canvasPngBytes: png.length
    }));
  `
  const result = spawnSync(electronBin, ['-e', probeScript], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 30_000
  })
  if (result.status !== 0) {
    throw new Error(
      `Electron native module verification failed (exit ${result.status}): ${result.stderr || result.stdout}`
    )
  }
  return JSON.parse(result.stdout.trim())
}

function verifyMacApp(appDir) {
  const resourcesDir = path.join(appDir, 'Contents', 'Resources')
  const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked')
  const electronBin = path.join(appDir, 'Contents', 'MacOS', 'Orbit')

  if (!fs.existsSync(electronBin)) {
    throw new Error(`Missing macOS Orbit executable at ${electronBin}`)
  }

  const allFiles = walkFiles(appDir).map((f) => path.relative(appDir, f).replace(/\\/g, '/'))
  const forbiddenWinFiles = allFiles.filter((f) => f.endsWith('.exe') || f.endsWith('.dll'))
  if (forbiddenWinFiles.length > 0) {
    throw new Error(`Windows binaries leaked into macOS .app: ${forbiddenWinFiles.join(', ')}`)
  }

  const sqliteNodes = allFiles.filter((f) => f.includes('better-sqlite3') && f.endsWith('.node'))
  const canvasNodes = allFiles.filter((f) => f.includes('@napi-rs/canvas') && f.endsWith('.node'))

  if (!sqliteNodes.some((f) => f.includes('darwin-arm64'))) {
    throw new Error(
      `Missing darwin-arm64 better-sqlite3 prebuild. Found: ${sqliteNodes.join(', ')}`
    )
  }
  if (
    sqliteNodes.some((f) => f.includes('darwin-x64') || f.includes('win32') || f.includes('linux'))
  ) {
    throw new Error(
      `Unexpected cross-platform better-sqlite3 prebuild in macOS .app: ${sqliteNodes.join(', ')}`
    )
  }
  if (!canvasNodes.some((f) => f.includes('darwin-arm64'))) {
    throw new Error(
      `Missing darwin-arm64 @napi-rs/canvas prebuild. Found: ${canvasNodes.join(', ')}`
    )
  }

  // Verify bundled Tesseract + tessdata
  const macTesseract = path.join(resourcesDir, 'bin', 'tesseract', 'darwin-arm64', 'tesseract')
  const engTrained = path.join(resourcesDir, 'tessdata', 'eng.traineddata')
  const benTrained = path.join(resourcesDir, 'tessdata', 'ben.traineddata')
  for (const required of [macTesseract, engTrained, benTrained]) {
    if (!fs.existsSync(required)) {
      throw new Error(`Missing required macOS resource: ${required}`)
    }
  }

  const runtimeCheck = verifyNativeModulesInsideElectron(electronBin, unpackedDir, 'darwin-arm64')
  return {
    target: 'darwin-arm64',
    sqliteNodes,
    canvasNodes,
    runtimeCheck
  }
}

function verifyLinuxDeb(debPath) {
  if (!fs.existsSync(debPath)) {
    throw new Error(`Missing Linux .deb artifact at ${debPath}`)
  }

  const controlInfo = execFileSync('dpkg-deb', ['--info', debPath], { encoding: 'utf8' })
  const contentsList = execFileSync('dpkg-deb', ['--contents', debPath], { encoding: 'utf8' })

  if (!/Architecture:\s*amd64\b/.test(controlInfo)) {
    throw new Error(`.deb Architecture is not amd64:\n${controlInfo}`)
  }
  for (const dep of ['tesseract-ocr', 'tesseract-ocr-eng', 'tesseract-ocr-ben', 'libsecret-1-0']) {
    if (!controlInfo.includes(dep)) {
      throw new Error(`.deb Depends missing required package '${dep}'.`)
    }
  }
  const leakedForeignArtifacts = contentsList
    .split(/\r?\n/)
    .filter(
      (line) =>
        /\.(?:exe|dll)\s*$/i.test(line) ||
        /resources\/bin\/tesseract\/darwin-arm64/i.test(line) ||
        /prebuilds\/darwin-arm64/i.test(line) ||
        /@napi-rs\/canvas-darwin-arm64/i.test(line)
    )
  if (leakedForeignArtifacts.length > 0) {
    throw new Error(
      `Windows binaries or darwin-arm64 resources leaked into Linux .deb package: ${leakedForeignArtifacts.join(', ')}`
    )
  }

  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-deb-verify-'))
  try {
    execFileSync('dpkg-deb', ['-x', debPath, extractDir], { stdio: 'inherit' })
    const optAppDir = path.join(extractDir, 'opt', 'Orbit')
    const resourcesDir = path.join(optAppDir, 'resources')
    const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked')
    const electronBin = path.join(optAppDir, 'Orbit')

    if (!fs.existsSync(electronBin)) {
      throw new Error(`Expected Linux Orbit binary at ${electronBin} after dpkg-deb -x.`)
    }

    const allFiles = walkFiles(optAppDir).map((f) =>
      path.relative(optAppDir, f).replace(/\\/g, '/')
    )
    const sqliteNodes = allFiles.filter((f) => f.includes('better-sqlite3') && f.endsWith('.node'))
    const canvasNodes = allFiles.filter((f) => f.includes('@napi-rs/canvas') && f.endsWith('.node'))

    if (!sqliteNodes.some((f) => f.includes('linux-x64'))) {
      throw new Error(`Missing linux-x64 better-sqlite3 prebuild. Found: ${sqliteNodes.join(', ')}`)
    }
    if (
      sqliteNodes.some((f) => f.includes('win32') || f.includes('darwin') || f.includes('arm64'))
    ) {
      throw new Error(
        `Unexpected cross-platform better-sqlite3 prebuild in .deb: ${sqliteNodes.join(', ')}`
      )
    }
    if (!canvasNodes.some((f) => f.includes('linux-x64-gnu'))) {
      throw new Error(
        `Missing linux-x64-gnu @napi-rs/canvas prebuild. Found: ${canvasNodes.join(', ')}`
      )
    }

    for (const langFile of ['eng.traineddata', 'ben.traineddata']) {
      const p = path.join(resourcesDir, 'tessdata', langFile)
      if (!fs.existsSync(p)) {
        throw new Error(`Missing tessdata file in Linux .deb: ${p}`)
      }
    }

    const runtimeCheck = verifyNativeModulesInsideElectron(electronBin, unpackedDir, 'linux-x64')
    return {
      target: 'linux-x64',
      debControlPreview: controlInfo.split('\n').slice(0, 20).join('\n'),
      sqliteNodes,
      canvasNodes,
      runtimeCheck
    }
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    let report
    if (opts.target === 'darwin-arm64' && opts.appDir) {
      report = verifyMacApp(path.resolve(opts.appDir))
    } else if (opts.target === 'linux-x64' && opts.debPath) {
      report = verifyLinuxDeb(path.resolve(opts.debPath))
    } else {
      throw new Error('Specify --target=darwin-arm64 --app-dir=... OR --target=linux-x64 --deb=...')
    }
    console.log(JSON.stringify(report, null, 2))
  } catch (err) {
    console.error(
      `[verify-electron-native-deps] ${err instanceof Error ? err.message : String(err)}`
    )
    process.exit(1)
  }
}
