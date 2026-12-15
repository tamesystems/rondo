import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

import rootViteConfig from '../../vite.config.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
const rootAliases =
  (rootViteConfig as { readonly resolve?: { readonly alias?: Record<string, string> } }).resolve
    ?.alias ?? {}

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  resolve: {
    alias: rootAliases,
  },
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'remix/component' },
  },
  build: {
    target: 'es2024',
    outDir: resolve(REPO_ROOT, '.verifiability-cache', 'bench', 'harness-dist'),
    emptyOutDir: true,
  },
})
