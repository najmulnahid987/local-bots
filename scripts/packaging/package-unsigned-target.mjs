#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
/**
 * Orchestrates reproducible unsigned packaging for a single native target
 * (`win32-x64` .exe, `darwin-arm64` .dmg, or `linux-x64` .deb). Must execute on the native target OS/arch.
 *
 * Never uses code-signing credentials, never notarizes, and never alters package versions.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { verifyEnvironment } from './verify-runner-environment.mjs'

function runStep(cmd, args, extraEnv = {}) {
  console.log(`\n==> ${cmd} ${args.join(' ')}`)
  if (process.platform === 'win32' && (cmd === 'npm' || cmd === 'npx')) {
    execFileSync('cmd.exe', ['/c', cmd, ...args], {
      stdio: 'inherit',
      env: { ...process.env, ...extraEnv }
    })
    return
  }
  execFileSync(cmd, args, {
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv }
  })
}

function parseOptions(argv) {
  const opts = {}
  for (const arg of argv) {
    if (arg.startsWith('--target=')) opts.target = arg.slice('--target='.length).trim()
    else if (arg.startsWith('--runner-label='))
      opts.runnerLabel = arg.slice('--runner-label='.length).trim()
    else if (arg.startsWith('--tag=')) opts.gitTag = arg.slice('--tag='.length).trim()
  }
  return opts
}

function main() {
  const opts = parseOptions(process.argv.slice(2))
  const target = opts.target
  if (target !== 'win32-x64' && target !== 'darwin-arm64' && target !== 'linux-x64') {
    throw new Error(
      `Specify --target=win32-x64, --target=darwin-arm64, or --target=linux-x64 (got '${target ?? ''}').`
    )
  }

  const projectRoot = process.cwd()
  const envSummary = verifyEnvironment({ projectRoot, target })
  console.log('Verified runner environment:', JSON.stringify(envSummary))

  // Build compiled out/ bundles
  runStep('npm', ['run', 'build'])

  const manifestCommonArgs = []
  if (opts.runnerLabel) manifestCommonArgs.push(`--runner-label=${opts.runnerLabel}`)
  if (opts.gitTag) manifestCommonArgs.push(`--tag=${opts.gitTag}`)

  if (target === 'win32-x64') {
    runStep('npx', ['electron-builder', '--win', '--x64', '--publish=never'], {
      CSC_IDENTITY_AUTO_DISCOVERY: 'false'
    })

    const unpackedDir = path.join(projectRoot, 'dist', 'win-unpacked')
    const installerPath = path.join(
      projectRoot,
      'dist',
      `Orbit-${envSummary.appVersion}-win-x64-setup.exe`
    )
    if (!fs.existsSync(installerPath)) {
      throw new Error(`Expected Windows NSIS installer not found at ${installerPath}`)
    }

    runStep('node', [
      'scripts/packaging/verify-electron-native-deps.mjs',
      '--target=win32-x64',
      `--unpacked-dir=${unpackedDir}`,
      `--installer=${installerPath}`
    ])

    runStep('node', [
      'scripts/packaging/generate-build-manifest.mjs',
      '--target=win32-x64',
      `--artifact=${installerPath}`,
      ...manifestCommonArgs
    ])
    runStep('node', [
      'scripts/packaging/generate-build-manifest.mjs',
      `--verify=${path.join(projectRoot, 'dist', 'build-manifest-win32-x64.json')}`
    ])
    return
  }

  if (target === 'darwin-arm64') {
    const tesseractBin = path.join(
      projectRoot,
      'resources',
      'bin',
      'tesseract',
      'darwin-arm64',
      'tesseract'
    )
    if (!fs.existsSync(tesseractBin)) {
      throw new Error(
        `Missing staged macOS ARM64 Tesseract binary at ${tesseractBin}. Run scripts/packaging/build-macos-tesseract-arm64.sh first.`
      )
    }

    // Enforce strictly unsigned macOS packaging (`mac.identity: null`, auto-discovery disabled)
    runStep(
      'npx',
      [
        'electron-builder',
        '--mac',
        'dmg',
        '--arm64',
        '--publish=never',
        '-c.mac.identity=null',
        '-c.mac.notarize=false'
      ],
      {
        CSC_IDENTITY_AUTO_DISCOVERY: 'false'
      }
    )

    const appDir = path.join(projectRoot, 'dist', 'mac-arm64', 'Orbit.app')
    const dmgPath = path.join(projectRoot, 'dist', `Orbit-${envSummary.appVersion}-mac-arm64.dmg`)

    if (!fs.existsSync(dmgPath)) {
      throw new Error(`Expected unsigned macOS .dmg not found at ${dmgPath}`)
    }

    // Confirm .app has zero Developer ID signature
    let codesignCheck
    try {
      codesignCheck = execFileSync('codesign', ['-dv', '--verbose=4', appDir], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      codesignCheck = String(err.stderr ?? err.stdout ?? '')
    }
    if (/Authority=Developer ID/i.test(codesignCheck)) {
      throw new Error('Unexpected Developer ID signature detected on unsigned CI build candidate!')
    }

    runStep('node', [
      'scripts/packaging/verify-electron-native-deps.mjs',
      '--target=darwin-arm64',
      `--app-dir=${appDir}`
    ])

    // Verify DMG structure via read-only attach without modifying or signing
    const mountDir = path.join(projectRoot, 'dist', 'dmg-mount-verify')
    fs.mkdirSync(mountDir, { recursive: true })
    try {
      execFileSync(
        'hdiutil',
        ['attach', dmgPath, '-readonly', '-nobrowse', '-mountpoint', mountDir],
        {
          stdio: 'inherit'
        }
      )
      const mountedApp = path.join(mountDir, 'Orbit.app')
      if (
        !fs.existsSync(
          path.join(
            mountedApp,
            'Contents',
            'Resources',
            'bin',
            'tesseract',
            'darwin-arm64',
            'tesseract'
          )
        )
      ) {
        throw new Error('Mounted DMG missing bundled darwin-arm64 Tesseract runtime.')
      }
      if (
        !fs.existsSync(
          path.join(mountedApp, 'Contents', 'Resources', 'tessdata', 'ben.traineddata')
        )
      ) {
        throw new Error('Mounted DMG missing bundled ben.traineddata.')
      }
    } finally {
      try {
        execFileSync('hdiutil', ['detach', mountDir, '-quiet'], { stdio: 'ignore' })
      } catch {
        // Ignore if attach failed before mount
      }
      fs.rmSync(mountDir, { recursive: true, force: true })
    }

    runStep('node', [
      'scripts/packaging/generate-build-manifest.mjs',
      '--target=darwin-arm64',
      `--artifact=${dmgPath}`,
      ...manifestCommonArgs
    ])
    runStep('node', [
      'scripts/packaging/generate-build-manifest.mjs',
      `--verify=${path.join(projectRoot, 'dist', 'build-manifest-darwin-arm64.json')}`
    ])
    return
  }

  // Linux x64 .deb
  runStep('npx', ['electron-builder', '--linux', 'deb', '--x64', '--publish=never'])

  const debPath = path.join(projectRoot, 'dist', `Orbit-${envSummary.appVersion}-linux-amd64.deb`)
  const resolvedDebPath = fs.existsSync(debPath)
    ? debPath
    : path.join(projectRoot, 'dist', `Orbit-${envSummary.appVersion}-linux-x64.deb`)

  if (!fs.existsSync(resolvedDebPath)) {
    throw new Error(`Expected Linux .deb artifact not found under dist/`)
  }

  runStep('node', [
    'scripts/packaging/verify-electron-native-deps.mjs',
    '--target=linux-x64',
    `--deb=${resolvedDebPath}`
  ])

  const tessVer = execFileSync('/usr/bin/tesseract', ['--version'], { encoding: 'utf8' })
    .split(/\r?\n/)[0]
    .trim()

  runStep('node', [
    'scripts/packaging/generate-build-manifest.mjs',
    '--target=linux-x64',
    `--tesseract-version=${tessVer}`,
    `--artifact=${resolvedDebPath}`,
    ...manifestCommonArgs
  ])
  runStep('node', [
    'scripts/packaging/generate-build-manifest.mjs',
    `--verify=${path.join(projectRoot, 'dist', 'build-manifest-linux-x64.json')}`
  ])
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main()
  } catch (err) {
    console.error(`[package-unsigned-target] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
