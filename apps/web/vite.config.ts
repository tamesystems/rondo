import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

import { buildVersion, versionMeta } from '@tamesystems/rondo-packager/vite'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

export default defineConfig(({ command }) => {
  const version = buildVersion(command, REPO_ROOT, 'Rondo')
  return {
    base: '/',
    plugins: [versionMeta('rondo-web', version)],
    define: {
      __RONDO_WEB_VERSION__: JSON.stringify(version),
      __STACKS_VERSION__: JSON.stringify(version),
    },
    resolve: {
      alias: {
        '@tamesystems/rondo-host/testing': resolve(REPO_ROOT, 'packages/rondo-host/src/testing.ts'),
        '@tamesystems/rondo-host': resolve(REPO_ROOT, 'packages/rondo-host/src/index.ts'),
        '@tamesystems/rondo-orchestrator/core': resolve(
          REPO_ROOT,
          'packages/rondo-orchestrator/src/core.ts',
        ),
        '@tamesystems/rondo-orchestrator': resolve(
          REPO_ROOT,
          'packages/rondo-orchestrator/src/index.ts',
        ),
        '@tamesystems/rondo-packager/android': resolve(
          REPO_ROOT,
          'packages/rondo-packager/src/android-project.ts',
        ),
        '@tamesystems/rondo-packager/browser': resolve(
          REPO_ROOT,
          'packages/rondo-packager/src/browser-zip.ts',
        ),
        '@tamesystems/rondo-packager/ignition': resolve(
          REPO_ROOT,
          'packages/rondo-packager/src/ignition-project.ts',
        ),
        '@tamesystems/rondo-stacks/core': resolve(REPO_ROOT, 'packages/rondo-stacks/src/core.ts'),
        '@tamesystems/rondo-stacks/scripts': resolve(
          REPO_ROOT,
          'packages/rondo-stacks/src/script-runner.ts',
        ),
        '@tamesystems/rondo-stacks': resolve(REPO_ROOT, 'packages/rondo-stacks/src/index.ts'),
        '@tamesystems/rondo-studio/workbench': resolve(REPO_ROOT, 'apps/studio/app/workbench.ts'),
        '@tamesystems/rondo-ui/format': resolve(REPO_ROOT, 'packages/rondo-ui/src/format.ts'),
        '@tamesystems/rondo-ui/links': resolve(REPO_ROOT, 'packages/rondo-ui/src/links.ts'),
        '@tamesystems/rondo-ui': resolve(REPO_ROOT, 'packages/rondo-ui/src/index.ts'),
      },
    },
    oxc: {
      jsx: { runtime: 'automatic', importSource: 'remix/component' },
    },
    build: {
      target: 'es2024',
      // Separate asset directory from Classic Page `./assets/` so hosted SPA bundles are never
      // mistaken for a single-file Classic Page runtime during browser-side `.zip` baking.
      assetsDir: 'web-assets',
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-remix',
                test: /node_modules\/.*\/(?:@remix-run|remix)\//,
              },
              {
                name: 'vendor-xstate-graph',
                test: /node_modules\/.*\/(?:xstate|@statelyai)\//,
              },
            ],
          },
        },
      },
    },
  }
})
