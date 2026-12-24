import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { parse as parseYaml } from 'yaml'

const require = createRequire(import.meta.url)

interface ElectronBuilderConfig {
  appId: string
  productName: string
  files: string[]
  asarUnpack: string[]
  extraResources: Array<{ from: string; to: string }>
  win: {
    executableName: string
    target: Array<{ target: string; arch: string[] }>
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

  it('3. deduplicates OCR assets via extraResources and preserves native asarUnpack rules', () => {
    const rawYml = fs.readFileSync(path.join(projectRoot, 'electron-builder.yml'), 'utf8')
    const config = parseYaml(rawYml) as ElectronBuilderConfig

    expect(config.asarUnpack).toEqual([
      '**/node_modules/better-sqlite3/**',
      '**/node_modules/@napi-rs/canvas*/**'
    ])
    expect(config.asarUnpack).not.toContain('resources/**')

    expect(config.extraResources).toEqual([
      { from: 'resources/bin', to: 'bin' },
      { from: 'resources/tessdata', to: 'tessdata' },
      { from: 'resources/licenses', to: 'licenses' }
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

  it('4. ensures dependency hygiene moves renderer-only deps to devDependencies while preserving all Main/worker runtime deps', () => {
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
})
