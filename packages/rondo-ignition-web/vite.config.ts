import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

const ROOT = resolve(import.meta.dirname, '../..')

/**
 * Self-contained Perspective module browser bundle.
 * Externalizes React & PerspectiveClient so Ignition's own window globals are reused with zero bloat.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@tamesystems/rondo-host': resolve(ROOT, 'packages/rondo-host/src/index.ts'),
      '@tamesystems/rondo-stacks/core': resolve(ROOT, 'packages/rondo-stacks/src/core.ts'),
      '@tamesystems/rondo-stacks/scripts': resolve(
        ROOT,
        'packages/rondo-stacks/src/script-runner.ts',
      ),
      '@tamesystems/rondo-stacks': resolve(ROOT, 'packages/rondo-stacks/src/index.ts'),
      '@tamesystems/rondo-ui/format': resolve(ROOT, 'packages/rondo-ui/src/format.ts'),
      '@tamesystems/rondo-ui/links': resolve(ROOT, 'packages/rondo-ui/src/links.ts'),
      '@tamesystems/rondo-ui': resolve(ROOT, 'packages/rondo-ui/src/index.ts'),
    },
  },
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'remix/component' },
  },
  build: {
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.ts'),
      name: 'E1StacksPerspective',
      formats: ['es', 'umd'],
      fileName: (format) => `e1-stacks-perspective.${format}.js`,
    },
    rolldownOptions: {
      external: ['react', 'react-dom', '@inductiveautomation/perspective-client'],
      output: {
        globals: {
          react: 'React',
          'react-dom': 'ReactDOM',
          '@inductiveautomation/perspective-client': 'PerspectiveClient',
        },
      },
    },
  },
})
