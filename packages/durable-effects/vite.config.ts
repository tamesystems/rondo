import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      'node-sqlite': 'src/node-sqlite.ts',
      indexeddb: 'src/indexeddb.ts',
      'expo-sqlite': 'src/expo-sqlite.ts',
      testing: 'src/testing.ts',
    },
    format: ['esm'],
    platform: 'neutral',
    fixedExtension: true,
    dts: {
      oxc: {},
      sourcemap: true,
    },
    sourcemap: true,
    clean: true,
    deps: {
      neverBundle: ['node:sqlite', 'expo-sqlite'],
    },
    outputOptions: {
      chunkFileNames: 'chunks/[name].mjs',
    },
  },
})
