import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

import {
  aisProxy,
  buildVersion,
  classicPageEntry,
  versionMeta,
} from '@tamesystems/rondo-packager/vite'

import { parseConfig } from './app/player/config.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

export default defineConfig(({ mode, command }) => {
  const version = buildVersion(command, REPO_ROOT, 'Rondo Player')
  return {
    base: './',
    ...(command === 'serve' ? { envDir: REPO_ROOT } : {}),
    plugins: [versionMeta('player', version), classicPageEntry()],
    define: { __PLAYER_VERSION__: JSON.stringify(version) },
    resolve: {
      alias: {
        '@tamesystems/rondo-host/testing': resolve(REPO_ROOT, 'packages/rondo-host/src/testing.ts'),
        '@tamesystems/rondo-host': resolve(REPO_ROOT, 'packages/rondo-host/src/index.ts'),
        '@tamesystems/rondo-stacks/core': resolve(REPO_ROOT, 'packages/rondo-stacks/src/core.ts'),
        '@tamesystems/rondo-stacks/scripts': resolve(
          REPO_ROOT,
          'packages/rondo-stacks/src/script-runner.ts',
        ),
        '@tamesystems/rondo-stacks': resolve(REPO_ROOT, 'packages/rondo-stacks/src/index.ts'),
        '@tamesystems/rondo-ui/format': resolve(REPO_ROOT, 'packages/rondo-ui/src/format.ts'),
        '@tamesystems/rondo-ui/links': resolve(REPO_ROOT, 'packages/rondo-ui/src/links.ts'),
        '@tamesystems/rondo-ui': resolve(REPO_ROOT, 'packages/rondo-ui/src/index.ts'),
      },
    },
    oxc: {
      jsx: { runtime: 'automatic', importSource: 'remix/component' },
    },
    server: {
      proxy: aisProxy(mode, [REPO_ROOT, import.meta.dirname], parseConfig),
    },
    preview: {
      open: '/home.html',
    },
    build: {
      target: 'es2024',
    },
  }
})
