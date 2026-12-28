import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { parse as parseYaml } from 'yaml'

const require = createRequire(import.meta.url)

interface ElectronBuilderConfig {
  appId: string
  productName: string
  files?: string[]
  asarUnpack: string[]
  extraResources: Array<{ from: string; to: string }>
  win: {
    executableName: string
    target: Array<{ target: string; arch: string[] }>
    files?: string[]
    extraResources?: Array<{ from: string; to: string; filter?: string[] }>
  }
  mac?: {
    icon?: string
    hardenedRuntime?: boolean
    gatekeeperAssess?: boolean
    entitlements?: string
    entitlementsInherit?: string
    target: Array<{ target: string; arch: string[] }>
    extendInfo?: Record<string, string>
    notarize?: boolean
    files?: string[]
    extraResources?: Array<{ from: string; to: string; filter?: string[] }>
  }
  dmg?: {
    artifactName: string
  }
  linux?: {
    executableName?: string
    icon?: string
    target: Array<{ target: string; arch: string[] }>
    maintainer?: string
    category?: string
    files?: string[]
  }
  deb?: {
    packageName?: string
    artifactName: string
    depends?: string[]
  }
  appImage?: {
    artifactName: string
  }
  nsis: {
    oneClick: boolean
    perMachine: boolean
    allowElevation: boolean
    allowToChangeInstallationDirectory: boolean
    deleteAppDataOnUninstall: boolean
    createDesktopShortcut: boolean
    createStartMenuShortcut: boolean
    shortcutName: string
    uninstallDisplayName: string
    runAfterFinish: boolean
    artifactName: string
  }
  npmRebuild: boolean
  publish?: unknown
}

function collectExternalSpecifiersFromBundle(bundlePath: string): string[] {
  const source = fs.readFileSync(bundlePath, 'utf8')
  const specifiers = new Set<string>()
  const requireMatches = source.matchAll(/require\((['"])([^'"]+)\1\)/g)
  for (const m of requireMatches) {
    specifiers.add(m[2])
  }
  const importMatches = source.matchAll(/import\((['"])([^'"]+)\1\)/g)
  for (const m of importMatches) {
    specifiers.add(m[2])
  }
  return [...specifiers]
}

function toPackageName(specifier: string): string | null {
  if (
    specifier.startsWith('node:') ||
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier === 'electron'
  ) {
    return null
  }
  const builtinModules = new Set([
    'crypto',
    'fs',
    'path',
    'url',
    'os',
    'inspector',
    'perf_hooks',
    'child_process',
    'util',
    'stream',
    'events',
    'buffer',
    'assert',
    'http',
    'https',
    'net',
    'zlib'
  ])
  if (builtinModules.has(specifier)) {
    return null
  }
  const pkgName = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0]

  // Ignore template placeholders like "{0}" or "${moduleSpecifier}" inside error strings
  if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(pkgName)) {
    return null
  }
  return pkgName
}

describe('Windows x64 Packaging Configuration & Asset Hygiene (Step 17.2.2)', () => {
  const projectRoot = path.resolve(__dirname, '../..')

  it('1. defines explicit Windows x64 NSIS target and assisted per-user installer options', () => {
    const rawYml = fs.readFileSync(path.join(projectRoot, 'electron-builder.yml'), 'utf8')
    const config = parseYaml(rawYml) as ElectronBuilderConfig

    expect(config.appId).toBe('com.orbit.app')
    expect(config.productName).toBe('Orbit')
    expect(config.win.executableName).toBe('Orbit')
    expect(config.win.target).toEqual([{ target: 'nsis', arch: ['x64'] }])

    expect(config.nsis).toEqual({
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: true,
      deleteAppDataOnUninstall: false,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'Orbit',
      uninstallDisplayName: 'Orbit',
      runAfterFinish: true,
      artifactName: 'Orbit-${version}-win-x64-setup.${ext}'
    })

    expect(config.publish).toBeUndefined()
    expect(config.npmRebuild).toBe(false)
  })

  it('2. validates electron-builder.yml against app-builder-lib and verifies strict main file allowlist', async () => {
    const { Packager, Arch } = require('app-builder-lib')
    const {
      getMainFileMatchers,
      getNodeModuleFileMatcher
    } = require('app-builder-lib/out/fileMatcher')
    const { computeFileSets } = require('app-builder-lib/out/util/appFileCopier')
    const { WinPackager } = require('app-builder-lib/out/winPackager')

    const packager = new Packager({ projectDir: projectRoot })
    await packager.validateConfig()

    const winPackager = new WinPackager(packager)
    const outDir = path.join(projectRoot, 'dist')
    const macroExpander = (it: string): string => winPackager.expandMacro(it, Arch[Arch.x64])

    const mainMatchers = getMainFileMatchers(
      projectRoot,
      '/app',
      macroExpander,
      winPackager.platformSpecificBuildOptions,
      winPackager,
      outDir,
      false
    )
    expect(mainMatchers).toHaveLength(1)

    const mainSets = await computeFileSets(mainMatchers, null, winPackager, false)
    const relFiles = mainSets.flatMap((fileSet: { files: string[] }) =>
      fileSet.files.map((f: string) => path.relative(projectRoot, f).replace(/\\/g, '/'))
    )

    expect(relFiles).toContain('package.json')
    expect(relFiles).toContain('resources/icon.png')
    expect(relFiles).toContain('out/main/index.js')
    expect(relFiles).toContain('out/main/docx-parser-worker.js')
    expect(relFiles).toContain('out/preload/index.js')
    expect(relFiles).toContain('out/renderer/index.html')

    for (const rel of relFiles) {
      const allowed =
        rel === 'package.json' || rel === 'resources/icon.png' || rel.startsWith('out/')
      expect(allowed).toBe(true)
    }

    // Verify Win x64 node_modules prebuild filter keeps win32-x64.node and drops other OS/arch prebuilds
    const nmMatcher = getNodeModuleFileMatcher(
      projectRoot,
      '/app',
      macroExpander,
      winPackager.platformSpecificBuildOptions,
      winPackager
    )
    const nmFilter = nmMatcher.createFilter()
    const winPrebuild = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/win32-x64.node'
    )
    const linuxPrebuild = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/linux-x64.node'
    )
    const darwinPrebuild = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/darwin-arm64.node'
    )
    const winArmPrebuild = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/win32-arm64.node'
    )
    const mkStat = (): { isDirectory: () => boolean } => ({ isDirectory: () => false })

    expect(nmFilter(winPrebuild, mkStat())).toBe(true)
    expect(nmFilter(linuxPrebuild, mkStat())).toBe(false)
    expect(nmFilter(darwinPrebuild, mkStat())).toBe(false)
    expect(nmFilter(winArmPrebuild, mkStat())).toBe(false)
  }, 30_000)

  it('3. deduplicates OCR assets via extraResources and isolates Windows OCR binaries to win target', () => {
    const rawYml = fs.readFileSync(path.join(projectRoot, 'electron-builder.yml'), 'utf8')
    const config = parseYaml(rawYml) as ElectronBuilderConfig

    expect(config.asarUnpack).toEqual([
      '**/node_modules/better-sqlite3/**',
      '**/node_modules/@napi-rs/canvas*/**'
    ])
    expect(config.asarUnpack).not.toContain('resources/**')

    expect(config.extraResources).toEqual([
      { from: 'resources/tessdata', to: 'tessdata' },
      { from: 'resources/licenses', to: 'licenses' }
    ])
    expect(config.win.extraResources).toEqual([
      {
        from: 'resources/bin',
        to: 'bin',
        filter: ['**/*', '!**/darwin-arm64/**', '!**/linux-x64/**']
      }
    ])
    expect(config.mac?.extraResources).toEqual([
      { from: 'resources/bin/tesseract/darwin-arm64', to: 'bin/tesseract/darwin-arm64' }
    ])
    expect(config.deb?.depends).toEqual([
      'libgtk-3-0',
      'libnotify4',
      'libnss3',
      'libxss1',
      'libxtst6',
      'xdg-utils',
      'libatspi2.0-0',
      'libuuid1',
      'libsecret-1-0',
      'tesseract-ocr',
      'tesseract-ocr-eng',
      'tesseract-ocr-ben'
    ])

    expect(fs.existsSync(path.join(projectRoot, 'resources/icon.png'))).toBe(true)
    expect(fs.existsSync(path.join(projectRoot, 'resources/bin/tesseract/tesseract.exe'))).toBe(
      true
    )
    expect(fs.existsSync(path.join(projectRoot, 'resources/tessdata/eng.traineddata'))).toBe(true)
    expect(fs.existsSync(path.join(projectRoot, 'resources/licenses/TESSERACT-LICENSE.txt'))).toBe(
      true
    )
  })

  it('4. configures macOS arm64 DMG and Linux x64 .deb targets with target-scoped native prebuild filters', async () => {
    const rawYml = fs.readFileSync(path.join(projectRoot, 'electron-builder.yml'), 'utf8')
    const config = parseYaml(rawYml) as ElectronBuilderConfig
    const entitlementsPlist = fs.readFileSync(
      path.join(projectRoot, 'build/entitlements.mac.plist'),
      'utf8'
    )

    // macOS Apple Silicon arm64 only (no Intel x64, no universal)
    expect(config.mac?.target).toEqual([{ target: 'dmg', arch: ['arm64'] }])
    expect(config.mac?.hardenedRuntime).toBe(true)
    expect(config.mac?.entitlements).toBe('build/entitlements.mac.plist')
    expect(config.mac?.entitlementsInherit).toBe('build/entitlements.mac.plist')
    expect(config.mac?.notarize).toBe(false)
    expect(config.mac?.extendInfo?.NSCameraUsageDescription).toBeUndefined()
    expect(config.mac?.extendInfo?.NSMicrophoneUsageDescription).toBeUndefined()
    expect(config.dmg?.artifactName).toBe('Orbit-${version}-mac-${arch}.${ext}')

    expect(entitlementsPlist).toContain('com.apple.security.cs.allow-jit')
    expect(entitlementsPlist).toContain('com.apple.security.cs.allow-unsigned-executable-memory')
    expect(entitlementsPlist).not.toContain(
      'com.apple.security.cs.allow-dyld-environment-variables'
    )

    // Linux x64 .deb initial target (no Snap, RPM, or Flatpak)
    expect(config.linux?.target).toEqual([{ target: 'deb', arch: ['x64'] }])
    expect(config.deb?.packageName).toBe('orbit')
    expect(config.deb?.artifactName).toBe('Orbit-${version}-linux-${arch}.${ext}')
    expect(config.appImage?.artifactName).toBe('Orbit-${version}-linux-${arch}.${ext}')
    expect(config.linux?.maintainer).not.toBe('electronjs.org')

    const { Packager, Arch } = require('app-builder-lib')
    const {
      getMainFileMatchers,
      getNodeModuleFileMatcher
    } = require('app-builder-lib/out/fileMatcher')
    const { MacPackager } = require('app-builder-lib/out/macPackager')
    const { LinuxPackager } = require('app-builder-lib/out/linuxPackager')

    const packager = new Packager({ projectDir: projectRoot })
    await packager.validateConfig()

    const mkStat = (): { isDirectory: () => boolean } => ({ isDirectory: () => false })
    const winSqlite = path.join(projectRoot, 'node_modules/better-sqlite3/prebuilds/win32-x64.node')
    const macArmSqlite = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/darwin-arm64.node'
    )
    const macX64Sqlite = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/darwin-x64.node'
    )
    const linuxX64Sqlite = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/linux-x64.node'
    )
    const linuxArmSqlite = path.join(
      projectRoot,
      'node_modules/better-sqlite3/prebuilds/linux-arm64.node'
    )

    // macOS arm64 keeps darwin-arm64.node & canvas-darwin-arm64 and excludes Windows/Linux/Intel
    const macPackager = new MacPackager(packager)
    const macMainMatchers = getMainFileMatchers(
      projectRoot,
      '/app',
      (it: string) => macPackager.expandMacro(it, Arch[Arch.arm64]),
      macPackager.platformSpecificBuildOptions,
      macPackager,
      path.join(projectRoot, 'dist'),
      false
    )
    expect(macMainMatchers).toHaveLength(1)

    const macFilter = getNodeModuleFileMatcher(
      projectRoot,
      '/app',
      (it: string) => macPackager.expandMacro(it, Arch[Arch.arm64]),
      macPackager.platformSpecificBuildOptions,
      macPackager
    ).createFilter()

    expect(macFilter(macArmSqlite, mkStat())).toBe(true)
    expect(macFilter(macX64Sqlite, mkStat())).toBe(false)
    expect(macFilter(winSqlite, mkStat())).toBe(false)
    expect(macFilter(linuxX64Sqlite, mkStat())).toBe(false)
    expect(
      macFilter(
        path.join(projectRoot, 'node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node'),
        mkStat()
      )
    ).toBe(true)
    expect(
      macFilter(
        path.join(projectRoot, 'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.node'),
        mkStat()
      )
    ).toBe(false)

    // Linux x64 keeps linux-x64.node & canvas-linux-x64-gnu and excludes Windows/macOS/arm64
    const linuxPackager = new LinuxPackager(packager)
    const linuxMainMatchers = getMainFileMatchers(
      projectRoot,
      '/app',
      (it: string) => linuxPackager.expandMacro(it, Arch[Arch.x64]),
      linuxPackager.platformSpecificBuildOptions,
      linuxPackager,
      path.join(projectRoot, 'dist'),
      false
    )
    expect(linuxMainMatchers).toHaveLength(1)

    const linuxFilter = getNodeModuleFileMatcher(
      projectRoot,
      '/app',
      (it: string) => linuxPackager.expandMacro(it, Arch[Arch.x64]),
      linuxPackager.platformSpecificBuildOptions,
      linuxPackager
    ).createFilter()

    expect(linuxFilter(linuxX64Sqlite, mkStat())).toBe(true)
    expect(linuxFilter(linuxArmSqlite, mkStat())).toBe(false)
    expect(linuxFilter(winSqlite, mkStat())).toBe(false)
    expect(linuxFilter(macArmSqlite, mkStat())).toBe(false)
    expect(
      linuxFilter(
        path.join(
          projectRoot,
          'node_modules/@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node'
        ),
        mkStat()
      )
    ).toBe(true)
    expect(
      linuxFilter(
        path.join(projectRoot, 'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.node'),
        mkStat()
      )
    ).toBe(false)
  }, 30_000)

  it('5. ensures dependency hygiene moves renderer-only deps to devDependencies while preserving all Main/worker runtime deps', () => {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
      name: string
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
    }

    expect(pkgJson.name).toBe('local-first-ai-workspace')

    for (const rendererOnlyPkg of [
      'lucide-react',
      'prismjs',
      'react-markdown',
      'react-router-dom',
      'remark-gfm'
    ]) {
      expect(pkgJson.dependencies[rendererOnlyPkg]).toBeUndefined()
      expect(pkgJson.devDependencies[rendererOnlyPkg]).toBeDefined()
    }

    expect(pkgJson.dependencies['mammoth']).toBeUndefined()
    expect(pkgJson.devDependencies['mammoth']).toBeUndefined()

    // Verify every external package required/imported by compiled Main, Worker, and Preload bundles
    // remains declared in production dependencies.
    const bundleFiles = [
      path.join(projectRoot, 'out/main/index.js'),
      path.join(projectRoot, 'out/main/docx-parser-worker.js'),
      path.join(projectRoot, 'out/preload/index.js')
    ]
    const chunksDir = path.join(projectRoot, 'out/main/chunks')
    if (fs.existsSync(chunksDir)) {
      for (const entry of fs.readdirSync(chunksDir)) {
        if (entry.endsWith('.js')) {
          bundleFiles.push(path.join(chunksDir, entry))
        }
      }
    }

    for (const bundleFile of bundleFiles) {
      if (!fs.existsSync(bundleFile)) continue
      for (const spec of collectExternalSpecifiersFromBundle(bundleFile)) {
        const pkgName = toPackageName(spec)
        if (pkgName) {
          expect(pkgJson.dependencies[pkgName]).toBeDefined()
        }
      }
    }
  })

  it('6. verifies target-specific OCR resource exclusions and Linux .deb Tesseract dependencies (Step 18.4)', async () => {
    const { Packager, Arch } = require('app-builder-lib')
    const { getFileMatchers } = require('app-builder-lib/out/fileMatcher')
    const { computeFileSets } = require('app-builder-lib/out/util/appFileCopier')
    const { WinPackager } = require('app-builder-lib/out/winPackager')
    const { MacPackager } = require('app-builder-lib/out/macPackager')
    const { LinuxPackager } = require('app-builder-lib/out/linuxPackager')

    const packager = new Packager({ projectDir: projectRoot })
    await packager.validateConfig()
    const outDir = path.join(projectRoot, 'dist')

    // Windows includes Windows tesseract.exe and excludes darwin-arm64 staging folder
    const winPackager = new WinPackager(packager)
    const winExtraMatchers = getFileMatchers(packager.config, 'extraResources', '/win-resources', {
      macroExpander: (it: string) => winPackager.expandMacro(it, Arch[Arch.x64]),
      customBuildOptions: winPackager.platformSpecificBuildOptions,
      globalOutDir: outDir,
      defaultSrc: projectRoot
    })
    const winExtraSets = await computeFileSets(winExtraMatchers, null, winPackager, false)
    const winExtraFiles = winExtraSets.flatMap((s: { files: string[] }) =>
      s.files.map((f: string) => path.relative(projectRoot, f).replace(/\\/g, '/'))
    )
    expect(winExtraFiles).toContain('resources/bin/tesseract/tesseract.exe')
    expect(winExtraFiles).toContain('resources/tessdata/eng.traineddata')
    expect(winExtraFiles).toContain('resources/tessdata/ben.traineddata')
    expect(winExtraFiles.some((f: string) => f.includes('darwin-arm64'))).toBe(false)

    // macOS includes darwin-arm64 extraResources + tessdata + licenses, never Windows tesseract.exe/DLLs
    const macPackager = new MacPackager(packager)
    const macExtraMatchers = getFileMatchers(packager.config, 'extraResources', '/mac-resources', {
      macroExpander: (it: string) => macPackager.expandMacro(it, Arch[Arch.arm64]),
      customBuildOptions: macPackager.platformSpecificBuildOptions,
      globalOutDir: outDir,
      defaultSrc: projectRoot
    })
    const macExtraSets = await computeFileSets(macExtraMatchers, null, macPackager, false)
    const macExtraFiles = macExtraSets.flatMap((s: { files: string[] }) =>
      s.files.map((f: string) => path.relative(projectRoot, f).replace(/\\/g, '/'))
    )
    expect(macExtraFiles).toContain('resources/bin/tesseract/darwin-arm64/README.md')
    expect(macExtraFiles).toContain('resources/tessdata/eng.traineddata')
    expect(macExtraFiles).toContain('resources/tessdata/ben.traineddata')
    expect(macExtraFiles.some((f: string) => f.endsWith('.exe') || f.endsWith('.dll'))).toBe(false)

    // Linux includes shared tessdata + licenses, never Windows .exe/DLLs or darwin-arm64 binaries
    const linuxPackager = new LinuxPackager(packager)
    const linuxExtraMatchers = getFileMatchers(
      packager.config,
      'extraResources',
      '/linux-resources',
      {
        macroExpander: (it: string) => linuxPackager.expandMacro(it, Arch[Arch.x64]),
        customBuildOptions: linuxPackager.platformSpecificBuildOptions,
        globalOutDir: outDir,
        defaultSrc: projectRoot
      }
    )
    const linuxExtraSets = await computeFileSets(linuxExtraMatchers, null, linuxPackager, false)
    const linuxExtraFiles = linuxExtraSets.flatMap((s: { files: string[] }) =>
      s.files.map((f: string) => path.relative(projectRoot, f).replace(/\\/g, '/'))
    )
    expect(linuxExtraFiles).toContain('resources/tessdata/eng.traineddata')
    expect(linuxExtraFiles).toContain('resources/tessdata/ben.traineddata')
    expect(linuxExtraFiles.some((f: string) => f.endsWith('.exe') || f.endsWith('.dll'))).toBe(
      false
    )
    expect(linuxExtraFiles.some((f: string) => f.includes('darwin-arm64'))).toBe(false)
  }, 30_000)
})
