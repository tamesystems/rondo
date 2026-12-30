import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { expect, it } from 'vite-plus/test'

import { buildAndroidProjectFiles } from '../packages/rondo-packager/src/android-project.ts'
import {
  bakeAndroidStackProject,
  ejectAndroidStack,
  HANDHELD_TRANSFER_SAMPLE,
} from './android-generators.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const ANDROID_DEPENDENCIES = join(REPO_ROOT, 'apps/player-android/node_modules')
const TSC = join(REPO_ROOT, 'node_modules/typescript/bin/tsc')

function writePackagedApp(app: string): void {
  const files = buildAndroidProjectFiles({
    spec: HANDHELD_TRANSFER_SAMPLE,
    version: '1.0.0',
    androidPackage: 'org.example.transfer',
    normalizedAisUrl: 'https://ais.example.com',
    scannerPreset: 'keyboard-wedge',
  })
  for (const [path, content] of Object.entries(files)) {
    const target = join(app, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

function linkDeclaredDependencies(app: string): void {
  const manifest = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
    devDependencies?: Record<string, string>
  }
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const link = join(app, 'node_modules', name)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(join(ANDROID_DEPENDENCIES, name), link, 'junction')
  }
}

function checkTypes(app: string) {
  const run = spawnSync(process.execPath, [TSC, '--noEmit', '--strict', '--pretty', 'false'], {
    cwd: app,
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (run.error) {
    throw run.error
  }
  return { status: run.status, output: `${run.stdout}${run.stderr}`.trim() }
}

it.each(['packaged', 'baked', 'ejected'] as const)(
  'typechecks the %s Android project with strict tsc and rejects a missing runtimeEnv',
  (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'rondo-android-tsc-'))
    try {
      const app = join(root, 'apps', kind)
      copyFileSync(join(REPO_ROOT, 'tsconfig.json'), join(root, 'tsconfig.json'))
      if (kind === 'packaged') {
        writePackagedApp(app)
      } else if (kind === 'baked') {
        bakeAndroidStackProject({
          spec: HANDHELD_TRANSFER_SAMPLE,
          outputDir: app,
          version: '1.0.0',
        })
      } else {
        ejectAndroidStack({ root, slug: kind, spec: HANDHELD_TRANSFER_SAMPLE })
      }
      linkDeclaredDependencies(app)

      const positive = checkTypes(app)
      expect(positive.output).toBe('')
      expect(positive.status).toBe(0)

      const appPath = join(app, 'src/App.tsx')
      const source = readFileSync(appPath, 'utf8')
      const missingRuntimeEnv = source.replace(/\s+runtimeEnv=\{runtimeEnv\}/, '')
      expect(missingRuntimeEnv).not.toBe(source)
      writeFileSync(appPath, missingRuntimeEnv)

      const negative = checkTypes(app)
      expect(negative.status).toBe(2)
      expect(negative.output).toMatch(/src\/App\.tsx.*Property 'runtimeEnv' is missing/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  65_000,
)
